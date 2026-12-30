/**
 * F2, F8, F9, F10: drafts. Claude, the local catalog, the CLI and manual edits
 * all go through validateDraft(). Nothing reaches the queue except via acceptPlan().
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AppError, Ctx, hasPhrase, json, normalize, PRIORITIES } from './context.ts';
import type { Row } from './db.ts';
import { act, reconcile } from './focus.ts';
import { briefHints } from './parse.ts';
import { readFocus } from './selection.ts';
import { moveSet, place } from './shelves.ts';
import { addDependency, categories, createCategory, createTask, findCategory, findDuplicate, getTask, requireCategory } from './tasks.ts';
import { catalogEntry, covers, parseTopics, sortTopics } from './topics.ts';
import { endOfDay, isDate, isTime, toInstant } from './time.ts';

const text = (max: number) => z.string().trim().max(max);
const when = z.string().nullable().describe('Local "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm", or null');

export const CardSchema = z.object({
  ref: text(60).min(1), title: text(200).min(1), description: text(2000), doneWhen: text(500),
  estimateMinutes: z.number().int().positive(), priority: z.enum(PRIORITIES).nullable(),
  checklist: z.array(text(400)), part: z.number().int().positive(), partTitle: text(120).nullable(), relevance: text(400),
  dependsOn: z.array(text(60)), availableAt: when, dueAt: when,
});
export const ItemSchema = z.object({
  key: text(80).min(1).describe('Stable kebab-case scenario ID'), title: text(200).min(1), aliases: z.array(text(80)),
  category: text(120).describe('Exactly one of the supplied category paths, or a suggested new "Area/Category"'),
  tags: z.array(text(60)), reason: text(400), reviewPrompt: text(600).nullable(),
  scope: z.enum(['in', 'uncertain']), cards: z.array(CardSchema).min(1),
});
export const BriefSchema = z.object({
  role: text(120).nullable(), topic: text(200), count: z.number().int().positive().nullable(), requiredExamples: z.array(text(120)),
  allowedTopics: z.array(text(120)), exclusions: z.array(text(120)), budgetMinutes: z.number().int().positive().nullable(),
  assumptions: z.array(text(400)),
});
export const PlanSchema = z.object({ goal: text(200).min(1), brief: BriefSchema, items: z.array(ItemSchema).max(40), questions: z.array(text(400)) });

/** The short contract from the requirements: a flat list of tasks. */
const SimpleSchema = z.object({
  goal: text(200).min(1), questions: z.array(text(400)).default([]),
  tasks: z.array(CardSchema.partial().required({ ref: true, title: true, estimateMinutes: true }).extend({ category: text(120) })).min(1),
});

export type Card = z.infer<typeof CardSchema>;
export type RawPlan = z.infer<typeof PlanSchema>;
export type Source = 'claude' | 'catalog' | 'import' | 'manual';
export interface Match { state: 'open' | 'done'; title: string; taskId: number | null; scenarioId: number | null }
export interface Item extends z.infer<typeof ItemSchema> {
  categoryId: number | null; issues: string[]; fits: boolean; match: Match | null;
}
export interface Draft extends Omit<RawPlan, 'items'> { items: Item[]; notes: string[]; source: Source; cardCap: number; totalMinutes: number; cardCount: number }

const malformed = (message: string, details?: unknown) => new AppError(422, 'malformed_plan', message, details);

export function parseRaw(raw: unknown): RawPlan {
  const simple = raw && typeof raw === 'object' && 'tasks' in raw && !('items' in raw);
  const r = simple ? SimpleSchema.safeParse(raw) : PlanSchema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0]!;
    throw malformed(`The plan is malformed at ${first.path.join('.') || 'the top level'}: ${first.message}`);
  }
  if (!simple) return r.data as RawPlan;
  const s = r.data as z.infer<typeof SimpleSchema>;
  return {
    goal: s.goal, questions: s.questions,
    brief: { role: null, topic: s.goal, count: null, requiredExamples: [], allowedTopics: [], exclusions: [], budgetMinutes: null, assumptions: [] },
    items: s.tasks.map(({ category, ...t }) => ({
      key: t.ref, title: t.title, aliases: [], category, tags: [], reason: '', reviewPrompt: null, scope: 'in' as const,
      cards: [{
        ref: t.ref, title: t.title, description: t.description ?? '', doneWhen: t.doneWhen ?? '', estimateMinutes: t.estimateMinutes,
        priority: t.priority ?? null, checklist: t.checklist ?? [], part: 1, partTitle: null, relevance: t.relevance ?? '',
        dependsOn: t.dependsOn ?? [], availableAt: t.availableAt ?? null, dueAt: t.dueAt ?? null,
      }],
    })),
  };
}

function instant(ctx: Ctx, s: string | null, end: boolean): number | null {
  if (s === null || s === '') return null;
  const [date, time] = s.split('T') as [string, string | undefined];
  if (!isDate(date) || (time !== undefined && !isTime(time.slice(0, 5)))) throw malformed(`“${s}” is not a valid local date`);
  if (time) return toInstant(date, time.slice(0, 5), ctx.zone);
  return end ? endOfDay(date, ctx.zone) : toInstant(date, '00:00', ctx.zone);
}

const VAGUE = /^(study|learn|review|read|read about|understand|practice|practise|work on|revise|explore|look at|look into|prepare)\s+(?:about\s+|for\s+)?(?:the\s+)?[\p{L}\p{N}-]+(?:\s+[\p{L}\p{N}-]+)?$/iu;
const stem = (s: string) => normalize(s).split(' ').map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)).join(' ');
const mentions = (hay: string, term: string) => ` ${stem(hay)} `.includes(` ${stem(term)} `);

/**
 * Structural problems (types, references, cycles, dates) reject the whole plan.
 * Judgement problems (scope, cap, category, duplicates) hold single items.
 */
export function validateDraft(ctx: Ctx, raw: unknown, opts: { input: string; source: Source; goalId?: number | null; cardCap?: number; partial?: boolean }): Draft {
  const topics = parseTopics(opts.input).length > 0;
  const plan = parseRaw(raw);
  const hints = briefHints(opts.input);
  const cardCap = opts.cardCap ?? hints.cardCap ?? ctx.settings.cardCap;
  const exclusions = [...new Set([...plan.brief.exclusions, ...hints.exclusions])];
  const budgetMinutes = hints.budgetMinutes ?? plan.brief.budgetMinutes;
  const count = hints.count ?? plan.brief.count;
  const brief = { ...plan.brief, exclusions, budgetMinutes, count };

  const refs = new Map<string, string[]>();
  for (const c of plan.items.flatMap((i) => i.cards)) {
    if (refs.has(c.ref)) throw malformed(`Two cards share the reference “${c.ref}”`);
    refs.set(c.ref, c.dependsOn);
    const available = instant(ctx, c.availableAt, false);
    const due = instant(ctx, c.dueAt, true);
    if (available && due && due < available) throw malformed(`“${c.title}” is due before it becomes available`);
  }
  for (const [ref, deps] of refs) for (const d of deps) if (!refs.has(d)) throw malformed(`“${ref}” depends on “${d}”, which does not exist`);
  assertAcyclic(plan.items);
  if (new Set(plan.items.map((i) => i.key)).size !== plan.items.length) throw malformed('Two exercises share the same ID');

  let used = 0;
  const items: Item[] = plan.items.map((i) => {
    const issues: string[] = [];
    const category = findCategory(ctx, i.category);
    if (!category) issues.push(`Choose a category. “${i.category}” does not exist yet.`);
    if (i.scope === 'uncertain') issues.push('May be outside your brief. Check it before adding.');
    for (const c of i.cards) {
      if (c.estimateMinutes > cardCap) issues.push(`“${c.title}” is ${c.estimateMinutes} minutes, over the ${cardCap}-minute cap.`);
      // A topic is broad on purpose, and each of its cards still needs a completion check.
      if (!topics && VAGUE.test(c.title)) issues.push(`“${c.title}” is too vague. Name one concrete action.`);
      if (!c.doneWhen) issues.push(`“${c.title}” has no completion check.`);
      const banned = exclusions.find((x) => mentions(`${c.title} ${c.doneWhen} ${c.checklist.join(' ')}`, x));
      if (banned) issues.push(`“${c.title}” covers “${banned}”, which you excluded.`);
    }
    if (exclusions.some((x) => mentions(i.title, x))) issues.push('This exercise is on your exclusion list.');
    const parts = Map.groupBy(i.cards, (c) => c.part);
    for (const [n, cards] of parts) {
      const total = cards.reduce((s, c) => s + c.estimateMinutes, 0);
      if (parts.size > 1 && total > 60) issues.push(`Part ${n} is ${total} minutes. Parts are at most 60.`);
    }
    const match = findMatch(ctx, i, category?.id ?? null);
    if (match?.state === 'done') issues.push(`You already completed “${match.title}”. Add it as a repeat, or review it instead.`);
    const fits = budgetMinutes === null || used + i.cards[0]!.estimateMinutes <= budgetMinutes;
    if (!issues.length && match?.state !== 'open') used += i.cards.reduce((s, c) => s + c.estimateMinutes, 0);
    return { ...i, categoryId: category?.id ?? null, issues, fits, match };
  });

  const notes: string[] = [];
  // Once part of a draft is accepted, the rest is not expected to be complete.
  for (const wanted of opts.partial ? [] : brief.requiredExamples) {
    if (!items.some((i) => [i.title, ...i.aliases, ...i.cards.map((c) => c.title)].some((t) => hasPhrase(t, wanted)))) notes.push(`You asked for “${wanted}”, but it is missing from this draft.`);
  }
  if (!opts.partial && count && items.length < count) notes.push(`You asked for ${count}. This draft has ${items.length}.`);
  const totalMinutes = items.flatMap((i) => i.cards).reduce((s, c) => s + c.estimateMinutes, 0);
  if (budgetMinutes && totalMinutes > budgetMinutes) notes.push(`This is ${totalMinutes} minutes of work for a ${budgetMinutes}-minute budget. ${totalMinutes - budgetMinutes} minutes remain for later.`);
  return { goal: plan.goal, brief, items, questions: plan.questions, notes, source: opts.source, cardCap, totalMinutes, cardCount: items.reduce((s, i) => s + i.cards.length, 0) };
}

function assertAcyclic(items: { cards: Card[] }[]): void {
  const edges = new Map<string, string[]>();
  for (const i of items) i.cards.forEach((c, n) => edges.set(c.ref, [...c.dependsOn, ...(n ? [i.cards[n - 1]!.ref] : [])]));
  const state = new Map<string, 1 | 2>();
  const visit = (r: string): void => {
    if (state.get(r) === 2) return;
    if (state.get(r) === 1) throw malformed('The plan has a circular dependency');
    state.set(r, 1);
    edges.get(r)!.forEach(visit);
    state.set(r, 2);
  };
  for (const r of edges.keys()) visit(r);
}

function findMatch(ctx: Ctx, i: z.infer<typeof ItemSchema>, categoryId: number | null): Match | null {
  const names = new Set([i.title, ...i.aliases].map(normalize));
  let done: Match | null = null;
  for (const s of ctx.db.all(`SELECT s.*, (SELECT count(*) FROM task t WHERE t.scenario_id = s.id AND t.status = 'open') open,
      (SELECT count(*) FROM task t WHERE t.scenario_id = s.id AND t.status = 'done') finished FROM scenario s ORDER BY s.id DESC`)) {
    // Single-card items keep model-chosen refs such as "t1" as keys, so a key alone is not proof.
    const same = (s.key === i.key && s.key.length > 4) || [s.title, ...json<string[]>(s.aliases, [])].some((n) => names.has(normalize(n)));
    if (!same) continue;
    if (s.open) return { state: 'open', title: s.title, taskId: null, scenarioId: s.id };
    if (s.finished) done ??= { state: 'done', title: s.title, taskId: null, scenarioId: s.id };
  }
  const task = categoryId ? findDuplicate(ctx, i.title, categoryId) : undefined;
  return task ? { state: 'open', title: task.title, taskId: task.id, scenarioId: null } : done;
}

// Stored drafts -------------------------------------------------------------

export function getCapture(ctx: Ctx, id: number): Row {
  const c = ctx.db.get('SELECT * FROM capture WHERE id = ?', id);
  if (!c) throw new AppError(404, 'plan_not_found', 'Plan not found');
  return c;
}

/** Categories, matches and exclusions may have changed since the draft was saved. */
function revalidate(ctx: Ctx, c: Row): Draft | null {
  const stored = json<Draft | null>(c.draft, null);
  return stored && validateDraft(ctx, rawFromDraft(stored), { input: c.input, source: stored.source, goalId: c.goal_id, cardCap: stored.cardCap, partial: c.receipt !== null });
}

export function viewPlan(ctx: Ctx, id: number) {
  const c = getCapture(ctx, id);
  return {
    id: c.id as number, input: c.input as string, status: c.status as string, goalId: c.goal_id as number | null, createdAt: c.created_at as number,
    goalTitle: c.goal_id ? (ctx.db.get('SELECT title FROM goal WHERE id = ?', c.goal_id)!.title as string) : null,
    topics: parseTopics(c.input), draft: revalidate(ctx, c), receipt: c.status === 'accepted' || c.status === 'draft' ? json<Receipt | null>(c.receipt, null) : null,
  };
}

export const listPlans = (ctx: Ctx) => ctx.db.all("SELECT id FROM capture WHERE status IN ('planning','draft') ORDER BY id DESC LIMIT 50").map((c) => viewPlan(ctx, c.id));

/** Saving a draft can only ever replace a draft. Accepted tasks are never touched. */
export function saveDraft(ctx: Ctx, id: number, raw: unknown, source: Source, cardCap?: number): Draft {
  const c = getCapture(ctx, id);
  if (!['saved', 'planning', 'draft'].includes(c.status)) throw new AppError(409, 'plan_closed', 'This plan is already finished');
  const draft = validateDraft(ctx, raw, { input: c.input, source, goalId: c.goal_id, cardCap });
  ctx.db.update('capture', id, { draft: JSON.stringify(draft), status: 'draft', source });
  return draft;
}

/** Turns an edited Draft (UI shape) back into the raw contract. */
export function rawFromDraft(d: Draft): RawPlan {
  return {
    goal: d.goal, brief: d.brief, questions: d.questions,
    items: d.items.map((i) => ({ key: i.key, title: i.title, aliases: i.aliases, category: i.category, tags: i.tags, reason: i.reason, reviewPrompt: i.reviewPrompt, scope: i.scope, cards: i.cards })),
  };
}

export function discardPlan(ctx: Ctx, id: number): void {
  getCapture(ctx, id);
  ctx.db.update('capture', id, { status: 'discarded', draft: null });
}

/** Extending a plan keeps the goal ID and everything already done under it. */
export function extendGoal(ctx: Ctx, captureId: number, goalId: number): void {
  if (!ctx.db.get('SELECT 1 FROM goal WHERE id = ?', goalId)) throw new AppError(404, 'goal_not_found', 'Goal not found');
  ctx.db.update('capture', captureId, { goal_id: goalId });
}

export interface AcceptInput {
  keys: string[]; mode?: 'queue' | 'start' | 'category'; commandId: string;
  /** Per item: add despite a match, or update the matched task instead. */
  resolutions?: Record<string, 'add' | 'update'>;
  current?: 'keep' | 'switch';
}
export interface Receipt { goalId: number | null; added: number; cards: number; taskIds: number[]; linked: string[]; held: string[]; remaining: number; missing: string[] }

export function acceptPlan(ctx: Ctx, id: number, p: AcceptInput): Receipt {
  return ctx.command(p.commandId, `plan:${id}:accept`, () => {
    const c = getCapture(ctx, id);
    if (c.status !== 'draft') throw new AppError(409, 'plan_closed', 'This plan has no draft to accept');
    const d = revalidate(ctx, c)!;
    for (const k of p.keys) if (!d.items.some((i) => i.key === k)) throw new AppError(422, 'unknown_item', `“${k}” is not in this draft`);

    // Topics planned earlier were never sent to the planner, so report them here, once.
    const topics = c.receipt ? [] : parseTopics(c.input);
    const { known, fresh } = sortTopics(ctx, topics);
    const missing = fresh.filter((t) => !d.items.some((i) => covers(i, t)));
    const linked: string[] = [...known];
    const held: string[] = [];
    const add: Item[] = [];
    const settled = new Set<string>();
    const existing = new Map<string, number>();
    for (const i of d.items.filter((x) => p.keys.includes(x.key))) {
      const resolution = p.resolutions?.[i.key];
      const issues = resolution === 'add' ? i.issues.filter((x) => !x.startsWith('You already completed')) : i.issues;
      if (i.match?.state === 'open' && resolution !== 'add') {
        if (resolution === 'update' && i.match.taskId && i.cards.length === 1) {
          const card = i.cards[0]!;
          ctx.db.run('UPDATE task SET done_when = ?, estimate = ?, priority = ?, revision = revision + 1 WHERE id = ?', card.doneWhen, card.estimateMinutes, card.priority, i.match.taskId);
        }
        const last = i.match.taskId ?? ctx.db.get("SELECT id FROM task WHERE scenario_id = ? AND status = 'open' ORDER BY part_index DESC, card_index DESC LIMIT 1", i.match.scenarioId)!.id;
        if (p.mode !== 'category') place(ctx, moveSet(ctx, [getTask(ctx, last)], 'queue').rows, 'queue');
        for (const card of i.cards) existing.set(card.ref, last);
        if (!known.some((t) => covers(i, t))) linked.push(i.match.title);
        settled.add(i.key);
      } else if (issues.length) held.push(i.title);
      else { add.push(i); settled.add(i.key); }
    }

    const chosen = new Set(add.flatMap((i) => i.cards.map((x) => x.ref)));
    for (const card of add.flatMap((i) => i.cards)) {
      const missing = card.dependsOn.find((r) => !chosen.has(r) && !existing.has(r));
      if (missing) {
        const title = d.items.flatMap((i) => i.cards).find((x) => x.ref === missing)!.title;
        throw new AppError(422, 'missing_dependency', `“${card.title}” needs “${title}”. Select both, or remove the dependency.`);
      }
    }

    let goalId: number | null = c.goal_id;
    if (add.length && !goalId) {
      goalId = ctx.db.insert('goal', {
        title: d.goal, input: ctx.settings.ai.retainInput ? c.input : null, brief: JSON.stringify({ ...d.brief, ...(parseTopics(c.input).length ? { fromTopics: true } : {}) }), budget_minutes: d.brief.budgetMinutes, created_at: ctx.now(),
      });
    }
    const ids = new Map<string, number>(existing);
    const taskIds: number[] = [];
    const batchAt = ctx.now();
    let position = 0;
    for (const i of add) {
      requireCategory(ctx, i.categoryId!);
      const attempt = (ctx.db.get('SELECT max(attempt) n FROM scenario WHERE goal_id = ? AND key = ?', goalId, i.key)?.n ?? 0) + 1;
      const scenarioId = ctx.db.insert('scenario', {
        goal_id: goalId!, key: i.key, attempt, title: i.title, aliases: JSON.stringify(i.aliases), reason: i.reason, review_prompt: i.reviewPrompt,
        estimate: i.cards.reduce((s, x) => s + x.estimateMinutes, 0),
      });
      i.cards.forEach((card, n) => {
        const taskId = createTask(ctx, {
          title: card.title, description: card.description, doneWhen: card.doneWhen, categoryId: i.categoryId!, goalId, batchAt, position: position++,
          priority: card.priority, estimate: card.estimateMinutes, availableAt: instant(ctx, card.availableAt, false), dueAt: instant(ctx, card.dueAt, true),
          scenarioId, partIndex: card.part, partTitle: card.partTitle ?? undefined, cardIndex: n + 1, tags: i.tags, checklist: card.checklist, relevance: card.relevance || i.reason, shelved: p.mode === 'category',
        });
        ids.set(card.ref, taskId);
        taskIds.push(taskId);
        if (n) addDependency(ctx, taskId, ids.get(i.cards[n - 1]!.ref)!);
      });
    }
    for (const card of add.flatMap((i) => i.cards)) {
      for (const r of card.dependsOn) if (ids.has(r) && ids.get(r) !== ids.get(card.ref)) addDependency(ctx, ids.get(card.ref)!, ids.get(r)!);
    }

    // Unselected and held items stay behind as the draft.
    const left = d.items.filter((i) => !settled.has(i.key));
    const gone = new Set(d.items.filter((i) => settled.has(i.key)).flatMap((i) => i.cards.map((x) => x.ref)));
    const items = left.map((i) => ({ ...i, cards: i.cards.map((x) => ({ ...x, dependsOn: x.dependsOn.filter((r) => !gone.has(r)) })) }));
    const cards = items.flatMap((i) => i.cards);
    const rest: Draft = { ...d, items, cardCount: cards.length, totalMinutes: cards.reduce((s, x) => s + x.estimateMinutes, 0) };
    const receipt: Receipt = { goalId, added: add.length, cards: taskIds.length, taskIds, linked, held, remaining: left.length, missing };
    ctx.db.update('capture', id, {
      goal_id: goalId, receipt: JSON.stringify(receipt), draft: left.length ? JSON.stringify(rest) : null, status: left.length ? 'draft' : 'accepted',
      input: left.length || ctx.settings.ai.retainInput ? c.input : '',
    });
    if (p.mode === 'start' && goalId) {
      act(ctx, { action: 'scope', revision: readFocus(ctx).revision, options: { scope: { goalId }, current: p.current } });
    } else reconcile(ctx);
    return receipt;
  });
}

/** Items safe to add without a look: valid, inside budget and not already queued. */
export const autoKeys = (d: Draft): string[] => d.items.filter((i) => !i.issues.length).map((i) => i.key);

/** Topic plans may name a new category. Creates it inside an area that exists, for items with no other problem. */
export function addTopicCategories(ctx: Ctx, d: Draft): void {
  ctx.db.tx(() => {
    for (const i of d.items.filter((x) => x.categoryId === null && x.issues.length === 1)) {
      const [area, name, extra] = i.category.split('/').map((s) => s.trim());
      if (!area || !name || extra !== undefined || findCategory(ctx, i.category)) continue;
      const all = categories(ctx);
      const parent = all.find((c) => normalize(c.area) === normalize(area) && !c.archived && c.area !== 'Inbox');
      if (parent && !all.some((c) => c.areaId === parent.areaId && normalize(c.name) === normalize(name))) createCategory(ctx, { areaId: parent.areaId, name });
    }
  });
}

// Local catalog ---------------------------------------------------------------

interface CatalogEntry {
  key: string; title: string; aliases: string[]; tags: string[]; reason: string; assumption: string; review: string;
  short: { title: string; steps: string[]; doneWhen: string }[];
  deep: { part: string; title: string; doneWhen: string }[];
}
let catalogCache: CatalogEntry[] | null = null;
export const catalog = (): CatalogEntry[] =>
  (catalogCache ??= JSON.parse(readFileSync(new URL('../templates/catalog/system-design.json', import.meta.url), 'utf8')));

const DESIGN = 'Interview preparation/System design';

/** Splits total effort into parts of at most 60 minutes and cards of at most `cap`. */
export function splitMinutes(total: number, cap: number): number[][] {
  const parts: number[][] = [];
  for (let left = total; left > 0; left -= 60) {
    const cards: number[] = [];
    for (let p = Math.min(60, left); p > 0; p -= cap) cards.push(Math.min(cap, p));
    parts.push(cards);
  }
  return parts;
}

export function catalogItem(e: CatalogEntry, total: number, cap: number): z.infer<typeof ItemSchema> {
  const sizes = splitMinutes(total, cap).flatMap((p, i) => p.map((m) => ({ part: i + 1, m })));
  const useDeep = total > 60;
  const source = useDeep ? e.deep.map((d) => ({ ...d, steps: [] as string[] })) : e.short.map((s) => ({ ...s, part: null as string | null }));
  if (sizes.length !== source.length) {
    throw new AppError(422, 'needs_claude', `The local catalog covers 45, 60 or 120 minutes with ${cap === 30 ? 'these' : '30-minute'} cards. Use Claude for a ${total}-minute plan, or add the cards by hand.`);
  }
  return {
    key: e.key, title: e.title, aliases: e.aliases, category: DESIGN, tags: e.tags, reason: e.reason, reviewPrompt: e.review, scope: 'in',
    cards: source.map((s, n) => ({
      ref: `${e.key}-${n + 1}`, title: s.title, description: `Scenario assumption: ${e.assumption}`, doneWhen: s.doneWhen, estimateMinutes: sizes[n]!.m,
      priority: null, checklist: s.steps, part: sizes[n]!.part, partTitle: s.part, relevance: e.reason, dependsOn: n ? [`${e.key}-${n}`] : [], availableAt: null, dueAt: null,
    })),
  };
}

const OTHER_TOPICS = /\b(dsa|heaps?|algorithms?|data structures?|leetcode|javascript|python|node(?:\.js)?|java|authori[sz]ation (?:project|story)|my project|behaviou?ral|star stor(?:y|ies))\b/i;

/** Offline planner. Answers only what the catalog really covers, and says so otherwise. */
export function catalogPlan(ctx: Ctx, c: Row): RawPlan {
  const input: string = c.input;
  const hints = briefHints(input);
  const topics = sortTopics(ctx, parseTopics(input)).fresh;
  const uncovered = topics.filter((t) => !catalogEntry(t));
  if (uncovered.length) {
    throw new AppError(422, 'needs_claude', `The local catalog has no plan for ${uncovered.join(', ')}. ${ctx.settings.ai.enabled ? 'Use Claude for this.' : 'Turn on Claude in Settings to plan it.'} Your topics are saved.`);
  }
  if (OTHER_TOPICS.test(input)) {
    throw new AppError(422, 'needs_claude', 'This request covers topics outside the local system design catalog. It is saved for Claude. You can also add the tasks by hand.');
  }
  const goalKeys = new Set(c.goal_id ? ctx.db.all('SELECT key FROM scenario WHERE goal_id = ?', c.goal_id).map((r) => r.key) : []);
  const wanted = input.replace(/\b(?:exclud(?:e|ing)|without|except|leave out)\s+[^.;\n]+/gi, '');
  const pool = catalog().filter((e) => !hints.exclusions.some((x) => [e.title, ...e.aliases].some((n) => mentions(n, x))));
  const named = topics.length ? [...new Set(topics.map((t) => catalogEntry(t)!))] : pool.filter((e) => [e.title, ...e.aliases].some((n) => hasPhrase(wanted, n)));
  const topic = pool.flatMap((e) => e.tags).find((t) => hasPhrase(/\bfocus(?:ed|ing)? on\s+(.+)/i.exec(wanted)?.[1] ?? '', t));
  const openEnded = /\b(system design|designs?|systems|scenarios|exercises|interview|more)\b/i.test(wanted);
  if (!named.length && !openEnded) {
    throw new AppError(422, 'needs_claude', 'Nothing in the local catalog matches this. It is saved for Claude. You can also add the tasks by hand.');
  }
  const single = named.length > 0 && hints.count === null && !/\b(prepare|interview|more)\b/i.test(wanted);
  const count = hints.count ?? (single ? named.length : 12);
  const taken = (e: CatalogEntry) => goalKeys.has(e.key)
    || !!ctx.db.get("SELECT 1 FROM scenario s JOIN task t ON t.scenario_id = s.id WHERE s.key = ? AND t.status IN ('open','done')", e.key);
  const rest = pool.filter((e) => !named.includes(e) && !taken(e) && (!topic || e.tags.includes(topic)));
  const chosen = [...named, ...rest].slice(0, Math.max(count, named.length));
  if (!chosen.length) throw new AppError(422, 'needs_claude', 'You have already used every matching exercise in the local catalog. Ask Claude for new ones.');
  const cap = hints.cardCap ?? ctx.settings.cardCap;
  return {
    goal: single && chosen.length === 1 ? chosen[0]!.title : 'System design practice',
    brief: {
      role: /\b(principal|staff|senior)\b[^.,]*?engineer/i.exec(input)?.[0] ?? null, topic: 'System design', count,
      requiredExamples: named.map((e) => e.aliases[0]!), allowedTopics: ['System design'], exclusions: hints.exclusions, budgetMinutes: hints.budgetMinutes,
      assumptions: ['Built from the local exercise catalog. These are suggestions, not reported interview questions.', ...(single ? chosen.map((e) => e.assumption) : [])],
    },
    items: chosen.map((e) => catalogItem(e, hints.totalMinutes ?? 45, cap)), questions: [],
  };
}
