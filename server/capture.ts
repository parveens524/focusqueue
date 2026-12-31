/** F1: one-step capture and the small set of priority, scope and selection commands. */
import { AppError, Ctx, hasPhrase, json, normalize, type Priority } from './context.ts';
import type { Row } from './db.ts';
import { joinDay, reconcile, viewFocus } from './focus.ts';
import { looksLikePlanning, parseQuick, parseRoutine, type QuickTask, type RoutineProposal } from './parse.ts';
import { readFocus, type Scope } from './selection.ts';
import { categories, createTask, findDuplicate, getTask, patchCategory, requireCategory, viewTask } from './tasks.ts';
import { parseTopics, requireTopicCount } from './topics.ts';
import { addDays, endOfDay, localDate, weekday } from './time.ts';

export type AppCommand =
  | { type: 'override'; categoryId: number; priority: Priority | null; expiresAt: number | null; label: string }
  | { type: 'priority'; taskId: number; priority: Priority | null; label: string }
  | { type: 'scope'; scope: Scope; label: string }
  | { type: 'selection'; taskIds: number[]; startId: number | null; label: string };

export type CaptureResult =
  | { kind: 'task'; captureId: number; task: Row; interpreted: string[]; queuedNext: boolean; outsidePlan: boolean }
  | { kind: 'confirm'; captureId: number; proposal: QuickTask; questions: string[] }
  | { kind: 'duplicate'; captureId: number; proposal: QuickTask; existing: Row }
  | { kind: 'routine'; captureId: number; proposal: RoutineProposal }
  | { kind: 'command'; captureId: number; command: AppCommand }
  | { kind: 'planning'; captureId: number; aiEnabled: boolean; topics?: string[] };

export interface CaptureInput {
  text: string; requestId: string; as?: 'auto' | 'task' | 'planning';
  /** Edited or manually entered fields. Skips interpretation. */
  fields?: Partial<Omit<QuickTask, 'uncertain'>> & { doneWhen?: string; notes?: string };
  duplicate?: 'update' | 'add';
}

export function capture(ctx: Ctx, input: CaptureInput): CaptureResult {
  const text = input.text.trim();
  if (!text) throw new AppError(422, 'empty', 'Type something to capture');
  // The raw words are committed on their own, before anything tries to interpret them.
  ctx.db.run('INSERT OR IGNORE INTO capture (request_id, input, created_at) VALUES (?, ?, ?)', input.requestId, text, ctx.now());
  return ctx.db.tx(() => {
    const row = ctx.db.get('SELECT * FROM capture WHERE request_id = ?', input.requestId)!;
    if (row.status === 'done') return json<CaptureResult>(row.receipt, null as never);
    // A resubmitted planning request points back at its own draft or result.
    if (['draft', 'accepted', 'discarded'].includes(row.status)) return { kind: 'planning', captureId: row.id, aiEnabled: ctx.settings.ai.enabled };
    const result = interpret(ctx, row, text, input);
    if (result.kind === 'task') {
      ctx.db.update('capture', row.id, { status: 'done', receipt: JSON.stringify(result), input: ctx.settings.ai.retainInput ? text : '' });
    } else ctx.db.update('capture', row.id, { status: result.kind === 'planning' ? 'planning' : 'saved' });
    return result;
  });
}

function interpret(ctx: Ctx, row: Row, text: string, input: CaptureInput): CaptureResult {
  const captureId: number = row.id;
  const cats = categories(ctx);
  const mode = input.as ?? 'auto';
  if (mode === 'planning') return { kind: 'planning', captureId, aiEnabled: ctx.settings.ai.enabled };
  if (mode === 'auto' && !input.fields) {
    const command = parseCommand(ctx, text);
    if (command) return { kind: 'command', captureId, command };
    const topics = parseTopics(text);
    requireTopicCount(topics);
    if (topics.length) return { kind: 'planning', captureId, aiEnabled: ctx.settings.ai.enabled, topics };
    if (looksLikePlanning(text)) return { kind: 'planning', captureId, aiEnabled: ctx.settings.ai.enabled };
    const routine = parseRoutine(text, cats);
    if (routine) return { kind: 'routine', captureId, proposal: routine };
  }
  const parsed = parseQuick(text, ctx.now(), ctx.zone, cats);
  const q: QuickTask = { ...parsed, ...input.fields, uncertain: input.fields || mode === 'task' ? [] : parsed.uncertain };
  if (q.uncertain.length) return { kind: 'confirm', captureId, proposal: q, questions: q.uncertain };
  const categoryId = q.categoryId ? requireCategory(ctx, q.categoryId).id : cats.find((c) => c.path === 'Inbox/Inbox')!.id;

  const day = (t: { available_at?: number | null; due_at?: number | null }) => {
    const at = t.due_at ?? t.available_at;
    return at ? localDate(at, ctx.zone) : null;
  };
  const existing = findDuplicate(ctx, q.title, categoryId, (t) => day(t) === day({ available_at: q.availableAt, due_at: q.dueAt }));
  if (existing && !input.duplicate) return { kind: 'duplicate', captureId, proposal: q, existing: viewTask(ctx, existing, cats) };

  let id: number;
  if (existing && input.duplicate === 'update') {
    id = existing.id;
    ctx.db.update('task', id, {
      priority: q.priority ?? existing.priority, estimate: q.estimate ?? existing.estimate,
      available_at: q.availableAt ?? existing.available_at, due_at: q.dueAt ?? existing.due_at, shelved: 0, revision: existing.revision + 1,
    });
  } else {
    id = createTask(ctx, {
      title: q.title, categoryId, priority: q.priority, estimate: q.estimate, availableAt: q.availableAt, dueAt: q.dueAt,
      doneWhen: input.fields?.doneWhen, notes: input.fields?.notes,
    });
  }
  const outsidePlan = joinDay(ctx, getTask(ctx, id));
  const before = readFocus(ctx).current_id;
  reconcile(ctx);
  const interpreted = describeTask(ctx, q, cats.find((x) => x.id === categoryId)!.path);
  return { kind: 'task', captureId, task: viewTask(ctx, getTask(ctx, id), cats), interpreted, queuedNext: before !== null && viewFocus(ctx).next?.id === id, outsidePlan };
}

function describeTask(ctx: Ctx, q: QuickTask, path: string): string[] {
  const fmt = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: ctx.zone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(ms);
  const interpreted = [path.replace('/', ' / ')];
  if (q.availableAt) interpreted.push(`Available ${fmt(q.availableAt)}`);
  if (q.dueAt) interpreted.push(`Due ${fmt(q.dueAt)}`);
  if (q.estimate) interpreted.push(`${q.estimate} min`);
  if (q.priority) interpreted.push(`${q.priority[0]!.toUpperCase()}${q.priority.slice(1)} priority`);
  return interpreted;
}

/** What capture would make of this text. Reads only, so it is safe to call while someone types. */
export function preview(ctx: Ctx, input: string): { kind: 'task' | 'planning' | 'routine' | 'command' | 'problem'; text: string } {
  const text = input.trim();
  const cats = categories(ctx);
  try {
    const command = parseCommand(ctx, text);
    if (command) return { kind: 'command', text: command.label };
    const topics = parseTopics(text);
    requireTopicCount(topics);
    if (topics.length) return { kind: 'planning', text: `${topics.length === 1 ? 'Topic' : `${topics.length} topics`}: ${topics.join(', ')}. ${ctx.settings.ai.enabled ? 'Claude plans it and adds the cards to your queue.' : 'Claude is off, so only the local catalog can plan it.'}` };
    if (looksLikePlanning(text)) return { kind: 'planning', text: 'This reads as a goal. You can plan it before anything is added.' };
    const routine = parseRoutine(text, cats);
    if (routine) return { kind: 'routine', text: `This reads as a routine: ${routine.title}` };
  } catch (e) {
    if (e instanceof AppError) return { kind: 'problem', text: e.message };
    throw e;
  }
  const q = parseQuick(text, ctx.now(), ctx.zone, cats);
  return { kind: 'task', text: `Reads as: ${describeTask(ctx, q, cats.find((c) => c.id === q.categoryId)?.path ?? 'Inbox').join(', ')}${q.uncertain.length ? '. You will be asked to check the details.' : ''}` };
}

export function parseCommand(ctx: Ctx, text: string): AppCommand | null {
  const cats = categories(ctx).filter((c) => !c.archived);
  let m = /^make (.+?) my top (?:category|priority)(?: (this week|today|until (\d{4}-\d{2}-\d{2})))?\.?$/i.exec(text);
  if (m) {
    const c = cats.find((x) => normalize(x.name) === normalize(m![1]!));
    if (!c) return null;
    const today = ctx.today();
    const until = m[3] ?? (m[2]?.toLowerCase() === 'today' ? today : addDays(today, (7 - weekday(today)) % 7));
    return { type: 'override', categoryId: c.id, priority: 'urgent', expiresAt: endOfDay(until, ctx.zone), label: `Put ${c.path} at Urgent until the end of ${until}` };
  }
  m = /^make this(?: task)? (urgent|high|normal|low)(?: priority)?\.?$/i.exec(text);
  if (m) {
    const id = readFocus(ctx).current_id;
    if (!id) throw new AppError(422, 'no_current', 'There is no current task to change');
    return { type: 'priority', taskId: id, priority: m[1]!.toLowerCase() as Priority, label: `Set “${getTask(ctx, id).title}” to ${m[1]}` };
  }
  if (/^show (everything|all)\.?$/i.test(text)) return { type: 'scope', scope: {}, label: 'Show everything' };
  m = /^(?:only show|show only) (?:my )?(.+?)(?: tasks?| work)?\.?$/i.exec(text);
  if (m) {
    const name = m[1]!;
    const category = cats.find((c) => normalize(c.name) === normalize(name));
    if (category) return { type: 'scope', scope: { categoryId: category.id }, label: `Only show ${category.path}` };
    const area = cats.find((c) => hasPhrase(c.area, name));
    if (area) return { type: 'scope', scope: { areaId: area.areaId }, label: `Only show ${area.area}` };
    return null;
  }
  m = /^focus on (.+?)\.?(?: start with (.+?))?\.?$/i.exec(text);
  if (m) {
    const open = ctx.db.all("SELECT t.id, t.title, t.scenario_id, s.title scenario, s.aliases FROM task t LEFT JOIN scenario s ON s.id = t.scenario_id WHERE t.status = 'open' ORDER BY t.part_index, t.card_index, t.id");
    const find = (name: string) => {
      const exact = open.filter((t) => t.scenario && [t.scenario, ...json<string[]>(t.aliases, [])].some((a) => normalize(a) === normalize(name)));
      const hits = exact.length ? exact : open.filter((t) => hasPhrase(`${t.scenario ?? ''} ${t.title}`, name));
      return hits.map((t) => t.id as number);
    };
    const names = m[1]!.split(/,|\band\b/i).map((s) => s.trim()).filter(Boolean);
    const groups = names.map((n) => ({ n, ids: find(n) }));
    if (groups.every((g) => !g.ids.length)) return null;
    const missing = groups.filter((g) => !g.ids.length).map((g) => g.n);
    if (missing.length) throw new AppError(422, 'not_found', `No open task matches ${missing.join(', ')}`);
    const start = m[2] ? find(m[2])[0] : undefined;
    if (m[2] && !start) throw new AppError(422, 'not_found', `No open task matches ${m[2]}`);
    return {
      type: 'selection', taskIds: [...new Set([...(start ? find(m[2]!) : []), ...groups.flatMap((g) => g.ids)])], startId: start ?? null,
      label: `Focus on ${names.join(', ')}${m[2] ? `, starting with ${m[2]}` : ''}`,
    };
  }
  return null;
}

/** Applies override and priority commands, and returns the exact inverse for Undo. */
export function applyCommand(ctx: Ctx, cmd: Extract<AppCommand, { type: 'override' | 'priority' }>): AppCommand {
  return ctx.db.tx(() => {
    if (cmd.type === 'override') {
      const c = requireCategory(ctx, cmd.categoryId);
      patchCategory(ctx, c.id, { override: cmd.priority && cmd.expiresAt ? { priority: cmd.priority, expiresAt: cmd.expiresAt } : null });
      const live = c.override && c.overrideExpiresAt! > ctx.now();
      return { type: 'override', categoryId: c.id, priority: live ? c.override : null, expiresAt: live ? c.overrideExpiresAt : null, label: 'Undo' };
    }
    const t = getTask(ctx, cmd.taskId);
    ctx.db.update('task', t.id, { priority: cmd.priority, revision: t.revision + 1 });
    return { type: 'priority', taskId: t.id, priority: t.priority, label: 'Undo' };
  });
}
