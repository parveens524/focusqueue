/** F12: daily targets, and the plan for an interview within 24 hours. */
import { AppError, Ctx, type DailyTarget } from './context.ts';
import type { Row } from './db.ts';
import { reconcile } from './focus.ts';
import { boosting, label, matchInterview, minutesLeft, windowOf } from './interviews.ts';
import { catalog, catalogItem } from './plans.ts';
import { getArticle, orderArticle, pastArticles, pickArticle, readingList, type Article } from './reading.ts';
import { rank, readFocus, type Ranked } from './selection.ts';
import { addDependency, categories, createTask, ensureInbox, findCategory, getTask } from './tasks.ts';
import { HOUR } from './time.ts';

type SlotStatus = 'planned' | 'done' | 'deferred' | 'empty' | 'needs_definition' | 'missed';

const slot = (ctx: Ctx, date: string, target: string) => ctx.db.get('SELECT * FROM daily_slot WHERE local_date = ? AND target = ?', date, target);

function setSlot(ctx: Ctx, date: string, target: string, status: SlotStatus, taskId: number | null, reason: string | null): void {
  ctx.db.run(`INSERT INTO daily_slot (local_date, target, task_id, status, reason) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (local_date, target) DO UPDATE SET task_id = excluded.task_id, status = excluded.status, reason = excluded.reason`, date, target, taskId, status, reason);
}

/** Unranked view that ignores scope, so a filter never changes the daily plan. */
function everything(ctx: Ctx): Ranked[] {
  const f = readFocus(ctx);
  const open = { ...f, current_id: null, scope: {}, selection: null, max_minutes: null, skipped_id: null };
  return rank(ctx, open).eligible;
}

export function reconcileDaily(ctx: Ctx): void {
  ctx.db.tx(() => {
    const today = ctx.today();
    const settings = ctx.settings;
    ctx.db.run("UPDATE daily_slot SET status = 'missed', reason = coalesce(reason, 'The day ended before this was finished') WHERE local_date < ? AND status IN ('planned','empty')", today);
    const targets = settings.daily.filter((t) => t.enabled);
    const used = new Set(ctx.db.all("SELECT task_id FROM daily_slot WHERE local_date = ? AND status = 'done' AND task_id IS NOT NULL", today).map((r) => r.task_id));
    const finished = ctx.db.all("SELECT DISTINCT t.* FROM event e JOIN task t ON t.id = e.task_id WHERE e.local_date = ? AND e.action IN ('done','review') AND e.reversed_by IS NULL AND t.kind <> 'followup' ORDER BY e.id", today);
    const crunch = crunchPlan(ctx);
    let ranked: Ranked[] | null = null;
    const eligible = () => (ranked ??= everything(ctx));

    for (const target of targets) {
      const s = slot(ctx, today, target.id);
      const linked = s?.task_id ? ctx.db.get('SELECT * FROM task WHERE id = ?', s.task_id) : undefined;
      if (s?.status === 'done' && linked && finished.some((t) => t.id === linked.id)) continue;
      if (s?.status === 'done' && linked) used.delete(linked.id);

      const qualifies = (t: Row) => !used.has(t.id) && (t.id === linked?.id
        || (target.kind === 'design' ? t.category_id === designCategory(ctx, target)
          : target.kind === 'topic' ? isTopicWork(ctx, t)
          : target.kind === 'reading' ? !!t.source_url && ctx.db.get('SELECT 1 FROM article WHERE url = ?', t.source_url)
            : false));
      const hit = finished.find(qualifies);
      if (hit) {
        used.add(hit.id);
        setSlot(ctx, today, target.id, 'done', hit.id, null);
        if (hit.source_url) ctx.db.run("UPDATE article SET state = 'read' WHERE url = ?", hit.source_url);
        continue;
      }
      if (crunch && defers(target, crunch, linked)) {
        const why = `${crunch.label} is close. ${target.kind === 'reading' ? 'Reading waits first.' : 'There is no time left after interview preparation.'}`;
        setSlot(ctx, today, target.id, 'deferred', linked?.status === 'open' ? linked.id : null, why);
        continue;
      }
      if (linked?.status === 'open' && linked.shelved && (target.kind === 'custom' || target.kind === 'reading')) {
        setSlot(ctx, today, target.id, 'deferred', linked.id, 'You put this back in its category. It returns tomorrow.');
        continue;
      }
      if (linked?.status === 'open' && !linked.shelved) {
        if (target.kind === 'custom' || target.kind === 'reading') addSteps(ctx, linked.id, target);
        if (s!.status !== 'planned') setSlot(ctx, today, target.id, 'planned', linked.id, null);
        continue;
      }
      if (target.kind === 'custom' && linked?.status === 'canceled') {
        setSlot(ctx, today, target.id, 'deferred', linked.id, 'You canceled today’s task. A new one is added tomorrow.');
        continue;
      }
      fill(ctx, today, target, eligible);
    }
  });
  // A card created here may be the first thing that qualifies.
  reconcile(ctx);
}

function defers(t: DailyTarget, crunch: Crunch, linked: Row | undefined): boolean {
  if (linked && crunch.fits.some((f) => f.id === linked.id)) return false;
  if (t.kind === 'reading') return true;
  if (t.kind === 'design' && crunch.fits.length) return false;
  return crunch.minutes - crunch.fits.reduce((n, f) => n + (f.estimate ?? 0), 0) < t.minutes;
}

const isTopicWork = (ctx: Ctx, t: Row): boolean =>
  t.goal_id !== null && !!ctx.db.get("SELECT 1 FROM goal WHERE id = ? AND json_extract(brief, '$.fromTopics')", t.goal_id);

const designCategory = (ctx: Ctx, t: DailyTarget): number | null => t.categoryId ?? findCategory(ctx, 'System design')?.id ?? null;

/** An open daily task without steps of its own takes the target's. */
const addSteps = (ctx: Ctx, id: number, target: DailyTarget) => {
  if (target.steps?.length) ctx.db.run("UPDATE task SET checklist = ?, revision = revision + 1 WHERE id = ? AND checklist = '[]'", JSON.stringify(target.steps), id);
};

const customCategory = (ctx: Ctx, t: DailyTarget): number | null => t.categoryId ?? (t.id === 'dsa' ? findCategory(ctx, 'DSA')?.id ?? null : null);

/** A daily target comes round again even if yesterday's was put back. */
const toQueue = (ctx: Ctx, id: number) => ctx.db.run('UPDATE task SET shelved = 0, revision = revision + 1 WHERE id = ? AND shelved = 1', id);

const readingTask = (a: Article, target: DailyTarget) => ({
  title: `Read “${a.title}”`, sourceUrl: a.url,
  description: `${a.publisher}. If it is longer than ${target.minutes} minutes, choose one section and write down its name.`,
});

const openReading = (ctx: Ctx) => ctx.db.get("SELECT t.*, a.id article_id, EXISTS (SELECT 1 FROM session x WHERE x.task_id = t.id) started FROM task t JOIN article a ON a.url = t.source_url WHERE t.status = 'open' LIMIT 1");

function fill(ctx: Ctx, today: string, target: DailyTarget, eligible: () => Ranked[]): void {
  if (target.kind === 'custom') {
    // A routine in the same category already covers this target today.
    const category = customCategory(ctx, target);
    const routine = category && ctx.db.get("SELECT id FROM task WHERE routine_id IS NOT NULL AND scheduled_date = ? AND category_id = ? AND status = 'open' ORDER BY id LIMIT 1", today, category);
    if (routine) return setSlot(ctx, today, target.id, 'planned', routine.id, null);
    if (!target.definition) return setSlot(ctx, today, target.id, 'needs_definition', null, `What should “${target.label}” mean each day? Define it once.`);
    const open = ctx.db.get(`SELECT t.id FROM daily_slot s JOIN task t ON t.id = s.task_id WHERE s.target = ? AND t.status = 'open' ORDER BY s.local_date DESC LIMIT 1`, target.id);
    if (open) toQueue(ctx, open.id);
    const id = open?.id ?? createTask(ctx, {
      title: `${target.label}: ${target.definition}`, estimate: target.minutes, doneWhen: target.id === 'dsa' ? 'The solution passes, and its time and space complexity are written down' : `Spend ${target.minutes} minutes and note one result`,
      categoryId: category ?? ensureInbox(ctx), follow: { mode: 'none' }, checklist: target.steps?.length ? target.steps : undefined,
    });
    addSteps(ctx, id, target);
    return setSlot(ctx, today, target.id, 'planned', id, null);
  }
  if (target.kind === 'reading') {
    const carried = openReading(ctx);
    if (carried) {
      toQueue(ctx, carried.id);
      addSteps(ctx, carried.id, target);
      return setSlot(ctx, today, target.id, 'planned', carried.id, null);
    }
    const a = pickArticle(ctx);
    if (!a) return setSlot(ctx, today, target.id, 'empty', null, 'No matching article');
    const id = createTask(ctx, {
      ...readingTask(a, target), estimate: target.minutes, categoryId: target.categoryId ?? ensureInbox(ctx),
      doneWhen: 'Record one takeaway and how it would change something you are building', follow: { mode: 'none' }, checklist: target.steps,
    });
    return setSlot(ctx, today, target.id, 'planned', id, null);
  }

  if (target.kind === 'topic') {
    const taken = new Set(ctx.db.all('SELECT task_id FROM daily_slot WHERE local_date = ? AND target <> ?', today, target.id).map((r) => r.task_id));
    const cards = eligible().filter((r) => !taken.has(r.task.id) && isTopicWork(ctx, r.task));
    const next = cards.find((r) => r.task.card_index > 1 || r.task.started) ?? cards[0];
    return next ? setSlot(ctx, today, target.id, 'planned', next.task.id, null) : setSlot(ctx, today, target.id, 'empty', null, 'No topic card is ready. Type a topic to add some.');
  }

  const categoryId = designCategory(ctx, target);
  const inCategory = eligible().filter((r) => r.task.category_id === categoryId);
  const fits = inCategory.filter((r) => r.task.estimate === null || r.task.estimate <= target.minutes);
  // Prefer the next card of something already begun.
  const next = fits.find((r) => r.task.card_index > 1 || r.task.started) ?? fits[0] ?? inCategory[0];
  if (next) return setSlot(ctx, today, target.id, 'planned', next.task.id, null);
  if (!categoryId) return setSlot(ctx, today, target.id, 'empty', null, 'Add a “System design” category first');
  const pending = ctx.db.get("SELECT min(shelved) shelved FROM task WHERE category_id = ? AND status = 'open' AND kind = 'task' HAVING count(*) > 0", categoryId);
  if (pending?.shelved) return setSlot(ctx, today, target.id, 'empty', null, 'Your design topics are all in their category. Pull one into the queue.');
  if (pending) return setSlot(ctx, today, target.id, 'empty', null, 'Your open design work is waiting, blocked or paused');
  if (!target.catalogApproved) return setSlot(ctx, today, target.id, 'empty', null, 'Nothing is queued. Allow the local catalog to fill this, or add a design task.');
  const entry = catalog().find((e) => !ctx.db.get('SELECT 1 FROM scenario WHERE key = ?', e.key));
  if (!entry) return setSlot(ctx, today, target.id, 'empty', null, 'You have used every exercise in the local catalog');
  const goalId = ctx.db.get("SELECT id FROM goal WHERE title = 'Daily design practice' AND status = 'active'")?.id
    ?? ctx.db.insert('goal', { title: 'Daily design practice', created_at: ctx.now() });
  const item = catalogItem(entry, 45, 30);
  const scenarioId = ctx.db.insert('scenario', { goal_id: goalId, key: item.key, title: item.title, aliases: JSON.stringify(item.aliases), estimate: 45, reason: item.reason, review_prompt: item.reviewPrompt });
  const ids = item.cards.map((c, n) => createTask(ctx, {
    title: c.title, description: c.description, doneWhen: c.doneWhen, categoryId, goalId, estimate: c.estimateMinutes, position: n,
    scenarioId, partIndex: 1, cardIndex: n + 1, tags: item.tags, checklist: c.checklist, relevance: item.reason,
  }));
  addDependency(ctx, ids[1]!, ids[0]!);
  setSlot(ctx, today, target.id, 'planned', ids[0]!, null);
}

export interface Crunch {
  interviewId: number; label: string; minutes: number;
  fits: { id: number; title: string; estimate: number | null }[];
  deferred: { id: number; title: string; reason: string }[];
  atRisk: { id: number; title: string; dueAt: number }[];
}

/** For the next interview within 24 h: what fits before the buffer, what does not, and what is at risk. */
export function crunchPlan(ctx: Ctx): Crunch | null {
  const now = ctx.now();
  const i = boosting(ctx).find((x) => windowOf(x, now) === 'day');
  if (!i) return null;
  const buffer = ctx.settings.interviewBuffer;
  let left = Math.max(0, minutesLeft(i, now, buffer));
  if (i.prepMinutes !== null) left = Math.min(left, i.prepMinutes);
  const minutes = left;
  const cats = new Map(categories(ctx).map((c) => [c.id, c.name]));
  const fits: Crunch['fits'] = [];
  const deferred: Crunch['deferred'] = [];
  for (const { task: t } of everything(ctx)) {
    if (!matchInterview(i, { ...(t as any), category: cats.get(t.category_id)! })) continue;
    const need = t.estimate ?? 15;
    if (need <= left) {
      fits.push({ id: t.id, title: t.title, estimate: t.estimate });
      left -= need;
    } else deferred.push({ id: t.id, title: t.title, reason: `Needs ${need} minutes, ${left} left before the ${buffer}-minute buffer` });
  }
  const atRisk = ctx.db.all("SELECT id, title, due_at FROM task WHERE status = 'open' AND soft_due = 0 AND due_at BETWEEN ? AND ?", now, i.startAt! + 2 * HOUR)
    .map((t) => ({ id: t.id, title: t.title, dueAt: t.due_at }));
  return { interviewId: i.id, label: label(i), minutes, fits, deferred, atRisk };
}

export function viewDaily(ctx: Ctx) {
  const today = ctx.today();
  return {
    date: today, crunch: crunchPlan(ctx),
    slots: ctx.settings.daily.filter((t) => t.enabled).map((t) => {
      const s = slot(ctx, today, t.id);
      const task = s?.task_id ? getTask(ctx, s.task_id) : null;
      return { id: t.id, label: t.label, minutes: t.minutes, kind: t.kind, status: (s?.status ?? 'planned') as SlotStatus, reason: (s?.reason ?? null) as string | null, categoryId: t.kind === 'design' ? designCategory(ctx, t) : null, taskId: task?.id ?? null, title: task?.title ?? null };
    }),
  };
}

export function defineTarget(ctx: Ctx, id: string, patch: Partial<Pick<DailyTarget, 'definition' | 'categoryId' | 'minutes' | 'enabled' | 'label' | 'catalogApproved' | 'steps'>>): void {
  const daily = ctx.settings.daily;
  const t = daily.find((x) => x.id === id);
  if (!t) throw new AppError(404, 'target_not_found', 'Daily target not found');
  Object.assign(t, patch);
  ctx.saveSettings({ daily });
  if (patch.steps && (t.kind === 'custom' || t.kind === 'reading')) {
    ctx.db.run("UPDATE task SET checklist = ?, revision = revision + 1 WHERE status = 'open' AND id = (SELECT task_id FROM daily_slot WHERE local_date = ? AND target = ?)", JSON.stringify(patch.steps), ctx.today(), id);
  }
  reconcileDaily(ctx);
}

/** Makes this today's post. The one it replaces goes back to its old place in the list. */
export function readToday(ctx: Ctx, id: number, commandId?: string): { today: boolean; replaced: number | null } {
  const result = ctx.command(commandId, 'reading:today', () => {
    const a = getArticle(ctx, id);
    const target = ctx.settings.daily.find((t) => t.kind === 'reading');
    const open = openReading(ctx);
    const finished = target && slot(ctx, ctx.today(), target.id)?.status === 'done';
    if (open && target && !finished) {
      if (open.article_id === id) return { replaced: null };
      if (open.started || open.notes) throw new AppError(409, 'reading_started', `You have already started “${getArticle(ctx, open.article_id).title}”. Finish or cancel it first, or choose Read next.`);
      orderArticle(ctx, id, 'top');
      const t = readingTask(a, target);
      ctx.db.update('task', open.id, { title: t.title, source_url: t.sourceUrl, description: t.description, tags: '[]', relevance: null, shelved: 0, revision: open.revision + 1 });
      return { replaced: open.article_id as number };
    }
    orderArticle(ctx, id, 'top');
    return { replaced: null };
  });
  reconcileDaily(ctx);
  return { ...result, today: openReading(ctx)?.article_id === id };
}

export function viewReading(ctx: Ctx) {
  const { topics, sources } = ctx.settings.reading;
  const target = viewDaily(ctx).slots.find((s) => s.kind === 'reading');
  const row = target?.taskId ? ctx.db.get('SELECT a.id FROM task t JOIN article a ON a.url = t.source_url WHERE t.id = ?', target.taskId) : undefined;
  const list = readingList(ctx);
  return {
    topics, sources, next: list.next, latest: list.latest.slice(0, 200), offTopic: list.offTopic.slice(0, 200), past: pastArticles(ctx),
    /** Null when the daily reading target is off. */
    today: target ? { status: target.status, reason: target.reason, taskId: target.taskId, article: row ? getArticle(ctx, row.id) : null } : null,
  };
}
