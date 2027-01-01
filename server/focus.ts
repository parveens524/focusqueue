/**
 * F3: the focus loop. Zero or one current task. Only an explicit action moves
 * the current card; arrivals, reprioritization and midnight never do.
 */
import { AppError, Ctx, json, type Follow } from './context.ts';
import type { Row } from './db.ts';
import { rank, readFocus, STALE_AFTER, type DayPlan, type Focus, type Ranking, type Scope } from './selection.ts';
import { recordAttempt, removeTask, resolveFollow, reverseAttempt, scheduleAfterCompletion, suspendChain, moveFollowUp, type Outcome, type Scheduled } from './reviews.ts';
import { reconcileRoutines } from './routines.ts';
import { addDependency, categories, getTask, viewTask } from './tasks.ts';
import { fileTopics, moveSet, place, topicKey } from './shelves.ts';
import { addDays, endOfDay, HOUR, MINUTE, toInstant } from './time.ts';

export type Action = 'start' | 'pause' | 'done' | 'later' | 'skip' | 'blocked' | 'cancel' | 'choose' | 'pin' | 'unpin'
  | 'end_day' | 'resume' | 'scope' | 'clear_selection' | 'reopen' | 'unblock' | 'resolve_gap' | 'dismiss_notice';

export interface ActionOptions {
  notes?: string; artifact?: string; follow?: Follow; prompt?: string; outcome?: Outcome | 'waiting'; date?: string;
  until?: number; preset?: '15m' | '1h' | 'tomorrow';
  reason?: string; prerequisiteId?: number;
  confirm?: boolean; scope?: Scope; maxMinutes?: number | null; showUnestimated?: boolean; current?: 'keep' | 'switch';
  count?: boolean; keepLater?: boolean;
}
export interface Command { action: Action; taskId?: number; revision: number; commandId?: string; options?: ActionOptions }

interface Interruption { sessionId: number; from: number; to: number }
const HEARTBEAT_GAP = 5 * MINUTE;

function setFocus(ctx: Ctx, patch: Row): void {
  const keys = Object.keys(patch);
  ctx.db.run(`UPDATE focus SET ${keys.map((k) => `${k} = ?, `).join('')}revision = revision + 1 WHERE id = 1`, ...keys.map((k) => patch[k]));
}

const openSession = (ctx: Ctx) => ctx.db.get('SELECT * FROM session WHERE end_at IS NULL');

/** Ends the running session. An unanswered gap is left out: unverified time is never counted. */
function stopSession(ctx: Ctx): void {
  const s = openSession(ctx);
  if (!s) return;
  const gap = ctx.getValue<Interruption | null>('interruption');
  if (gap && gap.sessionId === s.id) splitGap(ctx, s, gap);
  ctx.db.run('UPDATE session SET end_at = max(start_at, ?) WHERE end_at IS NULL', ctx.now());
}

function splitGap(ctx: Ctx, s: Row, gap: Interruption): void {
  ctx.db.update('session', s.id, { end_at: gap.from });
  ctx.db.insert('session', { task_id: s.task_id, start_at: gap.to });
  ctx.setValue('interruption', null);
}

/** Records that the app was alive, and notices when it was not while a timer ran. */
export function heartbeat(ctx: Ctx): void {
  ctx.db.tx(() => {
    const now = ctx.now();
    const last = ctx.getValue<number>('heartbeat');
    const s = openSession(ctx);
    if (s && last && now - Math.max(last, s.start_at) > HEARTBEAT_GAP) {
      const pending = ctx.getValue<Interruption | null>('interruption');
      ctx.setValue('interruption', { sessionId: s.id, from: pending?.sessionId === s.id ? pending!.from : Math.max(last, s.start_at), to: now });
    }
    ctx.setValue('heartbeat', now);
  });
}

function setCurrent(ctx: Ctx, id: number, reason: string, extra: Row = {}): void {
  setFocus(ctx, { current_id: id, reason, skipped_id: null, ...extra });
  ctx.event(id, 'selected', { reason });
}

/** Drops a pin that can no longer be honored, and says why. */
function checkPin(ctx: Ctx, f: Focus, ranking: Ranking): number | null {
  if (!f.pin_id) return null;
  if (ranking.eligible.some((r) => r.task.id === f.pin_id)) return f.pin_id;
  const why = ranking.excluded.find((e) => e.task.id === f.pin_id);
  if (why?.group === 'skipped') return null;
  const title = getTask(ctx, f.pin_id).title;
  setFocus(ctx, { pin_id: null, notice: `Unpinned “${title}”. ${why?.reason ?? 'It is no longer open'}.` });
  return null;
}

/** Fills an empty focus with the best eligible task. Does nothing while a card is showing. */
function advance(ctx: Ctx, force = false): void {
  const f = readFocus(ctx);
  if (f.current_id || f.suspended || !(force || ctx.settings.autoSelect)) return;
  const ranking = rank(ctx, f);
  const pin = checkPin(ctx, f, ranking);
  if (pin) return setCurrent(ctx, pin, 'You pinned this next.', { pin_id: null });
  const best = ranking.eligible[0];
  if (best) setCurrent(ctx, best.task.id, best.reason);
}

/** Runs on launch, on read and on a timer. Safe to repeat. */
export function reconcile(ctx: Ctx): void {
  ctx.db.tx(() => {
    reconcileRoutines(ctx);
    const f = readFocus(ctx);
    if (f.current_id && f.pin_id) checkPin(ctx, f, rank(ctx, f));
    else advance(ctx);
  });
}

function leaveCurrent(ctx: Ctx, extra: Row = {}): void {
  stopSession(ctx);
  setFocus(ctx, { current_id: null, reason: null, ...extra });
}

function closeTask(ctx: Ctx, t: Row, status: 'done' | 'canceled', notes?: string, artifact?: string): void {
  ctx.db.update('task', t.id, {
    status, closed_at: ctx.now(), snooze_until: null, block_reason: null, revision: t.revision + 1,
    ...(notes !== undefined ? { notes } : {}), ...(artifact !== undefined ? { artifact } : {}),
  });
}

const snapshot = (ctx: Ctx, t: Row): Row => {
  const c = categories(ctx).find((x) => x.id === t.category_id)!;
  return { title: t.title, kind: t.kind, category: c.path, categoryId: c.id, areaId: c.areaId, goalId: t.goal_id, routineId: t.routine_id };
};

function partMessage(ctx: Ctx, t: Row): string | null {
  if (t.scenario_id === null) return null;
  const left = ctx.db.get("SELECT coalesce(sum(estimate), 0) m, count(*) n FROM task WHERE scenario_id = ? AND status = 'open'", t.scenario_id)!;
  const partOpen = ctx.db.get("SELECT 1 FROM task WHERE scenario_id = ? AND part_index = ? AND status = 'open'", t.scenario_id, t.part_index);
  if (!left.n) return 'Exercise complete.';
  return partOpen ? null : `Part ${t.part_index} complete · ${left.m} minutes remaining.`;
}

export function act(ctx: Ctx, cmd: Command) {
  return ctx.command(cmd.commandId, `focus:${cmd.action}`, () => {
    const f = readFocus(ctx);
    if (f.revision !== cmd.revision) throw new AppError(409, 'stale_focus', 'The focus card changed in another window. Showing the latest.');
    const o = cmd.options ?? {};
    let message: string | null = null;
    let scheduled: Scheduled | null = null;
    let warnings: string[] = [];

    const current = (): Row => {
      if (!f.current_id || (cmd.taskId !== undefined && cmd.taskId !== f.current_id)) {
        throw new AppError(409, 'stale_focus', 'That task is no longer the current card');
      }
      return getTask(ctx, f.current_id);
    };
    const target = (): Row => {
      if (cmd.taskId === undefined) throw new AppError(422, 'task_required', 'Choose a task');
      return getTask(ctx, cmd.taskId);
    };

    switch (cmd.action) {
      case 'start': {
        const t = current();
        if (!openSession(ctx)) ctx.db.insert('session', { task_id: t.id, start_at: ctx.now() });
        ctx.setValue('heartbeat', ctx.now());
        setFocus(ctx, { notice: null });
        break;
      }
      case 'pause':
        current();
        stopSession(ctx);
        setFocus(ctx, {});
        break;
      case 'done': {
        const t = current();
        if (o.outcome === 'waiting') {
          if (t.kind !== 'followup') throw new AppError(422, 'not_a_follow_up', 'Only a follow-up can be still waiting');
          moveFollowUp(ctx, ctx.db.get('SELECT * FROM followup_plan WHERE id = ?', t.plan_id)!, o.date ?? '');
          ctx.event(t.id, 'still_waiting', { ...snapshot(ctx, t), date: o.date });
          leaveCurrent(ctx);
        } else if (t.kind === 'review') {
          if (!o.outcome) throw new AppError(422, 'outcome_required', 'Say how the recall went');
          stopSession(ctx);
          scheduled = recordAttempt(ctx, t, o.outcome, o.notes);
          setFocus(ctx, { current_id: null, reason: null });
          message = scheduled.date ? null : 'Series complete.';
        } else {
          stopSession(ctx);
          closeTask(ctx, t, 'done', o.notes, o.artifact);
          ctx.event(t.id, 'done', snapshot(ctx, t));
          if (t.kind === 'followup') ctx.db.run("UPDATE followup_plan SET status = 'completed' WHERE id = ?", t.plan_id);
          else scheduled = scheduleAfterCompletion(ctx, getTask(ctx, t.id), o.follow, o.prompt);
          setFocus(ctx, { current_id: null, reason: null });
          message = partMessage(ctx, t);
        }
        advance(ctx);
        break;
      }
      case 'later': {
        const t = current();
        const until = o.until ?? laterPreset(ctx, o.preset);
        if (until <= ctx.now()) throw new AppError(422, 'bad_time', 'Choose a time in the future');
        ctx.db.update('task', t.id, { snooze_until: until, revision: t.revision + 1 });
        ctx.event(t.id, 'later', { ...snapshot(ctx, t), until });
        leaveCurrent(ctx);
        advance(ctx);
        break;
      }
      case 'skip': {
        const t = current();
        leaveCurrent(ctx, { skipped_id: t.id });
        ctx.event(t.id, 'skipped', snapshot(ctx, t));
        advance(ctx);
        if (readFocus(ctx).current_id) message = `“${t.title}” comes back after this one.`;
        break;
      }
      case 'blocked': {
        const t = current();
        if (!o.reason?.trim() && !o.prerequisiteId) throw new AppError(422, 'reason_required', 'Add a reason or a prerequisite');
        if (o.prerequisiteId) addDependency(ctx, t.id, o.prerequisiteId);
        ctx.db.update('task', t.id, { block_reason: o.reason?.trim() || t.block_reason, revision: t.revision + 1 });
        ctx.event(t.id, 'blocked', { ...snapshot(ctx, t), reason: o.reason ?? null });
        leaveCurrent(ctx);
        advance(ctx);
        break;
      }
      case 'unblock': {
        const t = target();
        ctx.db.update('task', t.id, { block_reason: null, revision: t.revision + 1 });
        ctx.event(t.id, 'unblocked', {});
        advance(ctx);
        break;
      }
      case 'cancel': {
        const t = target();
        if (t.status !== 'open') throw new AppError(409, 'not_open', 'This task is already closed');
        if (t.id === f.current_id) leaveCurrent(ctx);
        closeTask(ctx, t, 'canceled');
        if (t.plan_id) ctx.db.run("UPDATE followup_plan SET status = 'stopped' WHERE id = ?", t.plan_id);
        ctx.event(t.id, 'canceled', snapshot(ctx, t));
        setFocus(ctx, {});
        advance(ctx);
        break;
      }
      case 'choose': {
        const t = target();
        chooseTask(ctx, f, t.id, !!o.confirm, 'You chose this.');
        break;
      }
      case 'pin': {
        const t = target();
        const r = rank(ctx, f);
        if (!r.eligible.some((x) => x.task.id === t.id)) {
          throw new AppError(422, 'not_eligible', r.excluded.find((e) => e.task.id === t.id)?.reason ?? 'This task cannot be pinned');
        }
        if (f.pin_id && f.pin_id !== t.id && !o.confirm) {
          throw new AppError(409, 'confirm_pin', `Replace the pinned task “${getTask(ctx, f.pin_id).title}”?`);
        }
        setFocus(ctx, { pin_id: t.id });
        advance(ctx);
        break;
      }
      case 'unpin':
        setFocus(ctx, { pin_id: null });
        break;
      case 'end_day':
        leaveCurrent(ctx, { suspended: 1 });
        ctx.event(null, 'end_day');
        break;
      case 'resume':
        setFocus(ctx, { suspended: 0, skipped_id: null });
        advance(ctx, true);
        break;
      case 'scope': {
        if (o.scope?.day && !f.day?.taskIds) throw new AppError(422, 'no_day_plan', 'There is no plan for today yet');
        const next: Focus = {
          ...f, scope: o.scope ?? f.scope, selection: null,
          max_minutes: o.maxMinutes === undefined ? f.max_minutes : o.maxMinutes,
          show_unestimated: o.showUnestimated === undefined ? f.show_unestimated : Number(o.showUnestimated),
        };
        applyScope(ctx, f, next, o.current);
        advance(ctx);
        break;
      }
      case 'clear_selection':
        setFocus(ctx, { selection: null, suspended: 0 });
        advance(ctx);
        break;
      case 'reopen':
        warnings = reopen(ctx, target(), !!o.keepLater);
        setFocus(ctx, {});
        advance(ctx);
        break;
      case 'resolve_gap': {
        const gap = ctx.getValue<Interruption | null>('interruption');
        const s = openSession(ctx);
        if (gap && s?.id === gap.sessionId && !o.count) splitGap(ctx, s, gap);
        ctx.setValue('interruption', null);
        setFocus(ctx, {});
        break;
      }
      case 'dismiss_notice':
        setFocus(ctx, { notice: null });
        break;
    }
    return { message, scheduled, warnings };
  });
}

function laterPreset(ctx: Ctx, preset: ActionOptions['preset']): number {
  if (preset === '15m') return ctx.now() + 15 * MINUTE;
  if (preset === '1h') return ctx.now() + HOUR;
  if (preset === 'tomorrow') return toInstant(addDays(ctx.today(), 1), ctx.settings.morningTime, ctx.zone);
  throw new AppError(422, 'time_required', 'Choose when to bring this back');
}

function chooseTask(ctx: Ctx, f: Focus, id: number, confirmed: boolean, reason: string): void {
  if (id === f.current_id) return;
  const r = rank(ctx, { ...f, skipped_id: null });
  if (!r.eligible.some((x) => x.task.id === id)) {
    throw new AppError(422, 'not_eligible', r.excluded.find((e) => e.task.id === id)?.reason ?? 'This task cannot be started now');
  }
  if (f.current_id && openSession(ctx) && !confirmed) {
    throw new AppError(409, 'confirm_switch', `Stop “${getTask(ctx, f.current_id).title}” and switch?`);
  }
  leaveCurrent(ctx);
  setCurrent(ctx, id, reason, { suspended: 0, ...(f.pin_id === id ? { pin_id: null } : {}) });
}

function applyScope(ctx: Ctx, f: Focus, next: Focus, choice: ActionOptions['current']): void {
  const row = {
    scope: JSON.stringify(next.scope), selection: next.selection ? JSON.stringify(next.selection) : null,
    max_minutes: next.max_minutes, show_unestimated: next.show_unestimated,
  };
  if (f.current_id) {
    const visible = rank(ctx, { ...next, current_id: null, skipped_id: null }).eligible.some((r) => r.task.id === f.current_id);
    if (!visible) {
      if (!choice) throw new AppError(409, 'confirm_scope', `“${getTask(ctx, f.current_id).title}” is outside that scope. Finish it first, or switch now?`);
      if (choice === 'switch') leaveCurrent(ctx);
    }
  }
  setFocus(ctx, row);
}

/** Shows only what was picked for today. Work that opens later today comes along by itself. */
export function startDay(ctx: Ctx, p: { taskIds: number[]; minutes: number; current?: 'keep' | 'switch'; commandId?: string }) {
  return ctx.command(p.commandId, 'day:start', () => {
    const picks = [...new Set(p.taskIds)].map((id) => getTask(ctx, id));
    if (!picks.length) throw new AppError(422, 'empty_plan', 'Pick at least one task');
    if (picks.some((t) => t.status !== 'open' || t.shelved)) throw new AppError(409, 'stale_plan', 'Some of these tasks changed. Look over the plan again.');
    const f = readFocus(ctx);
    const todayEnd = endOfDay(ctx.today(), ctx.zone);
    const later = rank(ctx, { ...f, current_id: null, scope: {}, selection: null }).excluded.filter((e) => e.group === 'waiting' && e.until! <= todayEnd).map((e) => e.task.id as number);
    const day: DayPlan = { date: ctx.today(), minutes: p.minutes, taskIds: [...new Set([...picks.map((t) => t.id as number), ...later])] };
    ctx.setValue('dayPlan', day);
    const next: Focus = { ...f, day, scope: { day: true }, selection: null, max_minutes: null };
    // A card that is only showing gives way. A running timer is asked about first.
    applyScope(ctx, f, next, p.current ?? (openSession(ctx) ? undefined : 'switch'));
    setFocus(ctx, { suspended: 0, skipped_id: null });
    advance(ctx);
    return { count: picks.length };
  });
}

/** Remembers that today's plan was turned down, so it is not offered again. */
export function skipDay(ctx: Ctx, commandId?: string) {
  return ctx.command(commandId, 'day:skip', () => {
    const f = readFocus(ctx);
    ctx.setValue('dayPlan', { date: ctx.today(), minutes: null, taskIds: null } satisfies DayPlan);
    setFocus(ctx, { suspended: 0, ...(f.scope.day ? { scope: '{}' } : {}) });
    advance(ctx);
    return {};
  });
}

/** Adds to today's plan, with anything the task still needs. */
export function addToDay(ctx: Ctx, taskIds: number[], commandId?: string) {
  return ctx.command(commandId, 'day:add', () => {
    const day = readFocus(ctx).day;
    if (!day?.taskIds) throw new AppError(422, 'no_day_plan', 'There is no plan for today yet');
    const rows = taskIds.map((id) => getTask(ctx, id));
    place(ctx, moveSet(ctx, rows.filter((t) => t.shelved), 'queue').rows, 'queue');
    const ids = new Set(day.taskIds);
    const stack = rows.filter((t) => t.status === 'open').map((t) => t.id as number);
    while (stack.length) {
      const id = stack.pop()!;
      if (ids.has(id)) continue;
      ids.add(id);
      stack.push(...ctx.db.all("SELECT p.id FROM dependency d JOIN task p ON p.id = d.prereq_id WHERE d.task_id = ? AND p.status = 'open'", id).map((r) => r.id));
    }
    ctx.setValue('dayPlan', { ...day, taskIds: [...ids] });
    setFocus(ctx, {});
    advance(ctx);
    return { count: ids.size - day.taskIds.length };
  });
}

/** While a plan is on, a new task joins it only when it is urgent or belongs to today. Says whether it was left out. */
export function joinDay(ctx: Ctx, t: Row): boolean {
  const f = readFocus(ctx);
  if (!f.scope.day || f.day!.taskIds!.includes(t.id)) return false;
  const todayEnd = endOfDay(ctx.today(), ctx.zone);
  const today = t.priority === 'urgent' || (t.due_at !== null && t.due_at <= todayEnd) || (t.available_at !== null && t.available_at > ctx.now() && t.available_at <= todayEnd);
  if (today) ctx.setValue('dayPlan', { ...f.day, taskIds: [...f.day!.taskIds!, t.id] });
  return !today;
}

/** "Focus on selection": a temporary subset with one current card. */
export function focusSelection(ctx: Ctx, p: { taskIds: number[]; startId?: number; current?: 'keep' | 'switch'; revision: number; commandId?: string }) {
  return ctx.command(p.commandId, 'focus:selection', () => {
    const f = readFocus(ctx);
    if (f.revision !== p.revision) throw new AppError(409, 'stale_focus', 'The focus card changed in another window. Showing the latest.');
    const ids = [...new Set(p.taskIds)];
    if (!ids.length) throw new AppError(422, 'empty_selection', 'Select at least one task');
    for (const id of ids) if (getTask(ctx, id).status !== 'open') throw new AppError(422, 'not_open', 'Every selected task must be open');
    // Choosing something by name or by hand is a request to work on it, wherever it is kept.
    place(ctx, ids.map((id) => getTask(ctx, id)).filter((t) => t.shelved), 'queue');
    if (p.startId && !ids.includes(p.startId)) throw new AppError(422, 'bad_start', 'Start with one of the selected tasks');
    const next: Focus = { ...f, selection: ids };
    const mustSwitch = f.current_id !== null && p.startId !== undefined && p.startId !== f.current_id;
    if (mustSwitch && !p.current) throw new AppError(409, 'confirm_scope', `Finish “${getTask(ctx, f.current_id!).title}” first, or switch now?`);
    applyScope(ctx, f, next, p.current);
    const after = readFocus(ctx);
    if (p.startId && after.current_id !== p.startId) {
      if (after.current_id && p.current !== 'switch') {
        if (!rank(ctx, after).eligible.some((r) => r.task.id === p.startId)) throw new AppError(422, 'not_eligible', 'The starting task is not eligible yet');
        setFocus(ctx, { pin_id: p.startId });
      } else chooseTask(ctx, after, p.startId, true, 'You asked to start with this.');
    }
    setFocus(ctx, { suspended: 0 });
    advance(ctx);
    return { count: ids.length };
  });
}

/** Moves topics between their category and the queue. A topic's cards, and anything it still needs, move together. */
export function moveTasks(ctx: Ctx, p: { taskIds: number[]; to: 'queue' | 'category'; commandId?: string }) {
  return ctx.command(p.commandId, `move:${p.to}`, () => {
    const asked = [...new Set(p.taskIds)].map((id) => getTask(ctx, id));
    const { rows, needed } = moveSet(ctx, asked, p.to);
    if (!rows.length) {
      throw new AppError(422, 'nothing_to_move', p.to === 'queue' ? 'That is already in your queue'
        : asked.every((t) => t.status === 'open' && t.shelved) ? 'That is already in its category'
        : 'Only open tasks can go back to a category. Reviews, follow-ups and routines follow their own schedule.');
    }
    place(ctx, rows, p.to);
    const ids = new Set(rows.map((t) => t.id as number));
    const f = readFocus(ctx);
    if (p.to === 'category') {
      if (f.current_id && ids.has(f.current_id)) leaveCurrent(ctx);
      if (f.selection?.some((id) => ids.has(id))) {
        const left = f.selection.filter((id) => !ids.has(id));
        setFocus(ctx, { selection: left.length ? JSON.stringify(left) : null });
      }
    }
    setFocus(ctx, {});
    if (readFocus(ctx).pin_id) checkPin(ctx, readFocus(ctx), rank(ctx));
    advance(ctx);
    return { taskIds: [...ids], topics: new Set(rows.map(topicKey)).size, needed };
  });
}

/** Reverses credit and returns the task to the queue. Never touches the current card. */
function reopen(ctx: Ctx, t: Row, keepLater: boolean): string[] {
  if (t.status === 'open') throw new AppError(409, 'already_open', 'This task is already open');
  const done = ctx.db.get("SELECT id FROM event WHERE task_id = ? AND action IN ('done','review','missed','canceled') AND reversed_by IS NULL ORDER BY id DESC LIMIT 1", t.id);
  const undo = ctx.event(t.id, 'reopened', { title: t.title });
  if (done) ctx.db.update('event', done.id, { reversed_by: undo });
  if (t.kind === 'review' && t.status === 'done') {
    if (!reverseAttempt(ctx, t, keepLater).reopened) return ['Credit removed. The later review stays as it is.'];
  } else if (t.plan_id) {
    if (ctx.db.get("SELECT 1 FROM task WHERE plan_id = ? AND status = 'open'", t.plan_id)) {
      throw new AppError(409, 'needs_reconciliation', 'This series already has another pending item');
    }
    ctx.db.run("UPDATE followup_plan SET status = 'active' WHERE id = ?", t.plan_id);
  } else if (t.status === 'done') suspendChain(ctx, t);
  ctx.db.update('task', t.id, { status: 'open', closed_at: null, revision: t.revision + 1 });
  const affected = ctx.db.all(`SELECT t.title, t.status, t.id FROM dependency d JOIN task t ON t.id = d.task_id
    WHERE d.prereq_id = ? AND (t.status = 'done' OR t.id = (SELECT current_id FROM focus))`, t.id);
  return affected.map((a) => `“${a.title}” depends on this and is ${a.status === 'done' ? 'already done' : 'your current card'}. It was left unchanged.`);
}

/** Undo for a fresh capture or batch: removes only tasks nobody has touched. */
export function undoAdd(ctx: Ctx, ids: number[]): { removed: number; kept: number } {
  return ctx.db.tx(() => {
    let removed = 0;
    for (const id of ids) {
      const t = ctx.db.get('SELECT * FROM task WHERE id = ?', id);
      if (!t || t.status !== 'open' || t.revision !== 1 || ctx.db.get('SELECT 1 FROM session WHERE task_id = ?', id)) continue;
      if (readFocus(ctx).current_id === id) leaveCurrent(ctx);
      const sel = readFocus(ctx).selection;
      if (sel?.includes(id)) setFocus(ctx, { selection: JSON.stringify(sel.filter((x) => x !== id)) });
      fileTopics(ctx, t.category_id, [topicKey(t)], null);
      removeTask(ctx, id);
      removed++;
    }
    ctx.db.run('DELETE FROM scenario WHERE NOT EXISTS (SELECT 1 FROM task WHERE scenario_id = scenario.id) AND NOT EXISTS (SELECT 1 FROM followup_plan p WHERE p.scenario_id = scenario.id)');
    advance(ctx);
    return { removed, kept: ids.length - removed };
  });
}

export function trackedMs(ctx: Ctx, taskId: number): number {
  return ctx.db.get<{ ms: number }>('SELECT coalesce(sum(coalesce(end_at, ?) - start_at), 0) ms FROM session WHERE task_id = ?', ctx.now(), taskId)!.ms;
}

export function viewFocus(ctx: Ctx) {
  const f = readFocus(ctx);
  const settings = ctx.settings;
  const ranking = rank(ctx, f);
  const cats = categories(ctx);
  const { eligible, excluded } = ranking;
  const group = (g: string) => excluded.filter((e) => e.group === g);
  const release = group('waiting').sort((a, b) => a.until! - b.until!)[0];

  const now = ctx.now();
  const todayEnd = endOfDay(ctx.today(), settings.zone);
  let state: string;
  if (f.current_id) state = 'working';
  else if (f.suspended) state = 'suspended';
  else if (eligible.length) state = 'manual';
  else if (group('skipped').length) state = 'skipped';
  else if (f.selection && !excluded.some((e) => f.selection!.includes(e.task.id))) state = 'selection_done';
  else if (f.scope.day && !group('blocked').length && !(release?.task.snooze_until > now && release!.until! <= todayEnd)) state = 'plan_done';
  else if (release) state = 'waiting';
  else if (group('blocked').length) state = 'blocked';
  else if (group('filtered').length + group('unestimated').length) state = 'filtered';
  else state = 'all_done';

  const hidden = [...group('filtered'), ...group('unestimated'), ...group('shelved')]
    .filter((e) => !e.task.soft_due && e.task.due_at && e.task.due_at <= now + 2 * HOUR)
    .map((e) => ({ id: e.task.id, title: e.task.title, dueAt: e.task.due_at, overdue: e.task.due_at < now, shelved: e.group === 'shelved' }));

  let current = null;
  let urgent = null;
  if (f.current_id) {
    const t = getTask(ctx, f.current_id);
    const s = openSession(ctx);
    const scenario = t.scenario_id ? ctx.db.get('SELECT * FROM scenario WHERE id = ?', t.scenario_id) : null;
    const siblings = t.scenario_id
      ? ctx.db.all('SELECT id, title, status, estimate, part_index, part_title, notes, artifact FROM task WHERE scenario_id = ? ORDER BY part_index, card_index', t.scenario_id) : [];
    const plan = t.plan_id ? ctx.db.get('SELECT p.*, s.notes source_notes, s.title source_title, s.artifact source_artifact FROM followup_plan p JOIN task s ON s.id = p.task_id WHERE p.id = ?', t.plan_id) : null;
    const gap = ctx.getValue<Interruption | null>('interruption');
    current = {
      ...viewTask(ctx, t, cats), reason: f.reason,
      goal: t.goal_id ? ctx.db.get('SELECT title FROM goal WHERE id = ?', t.goal_id)!.title : null,
      running: s?.task_id === t.id, startedAt: s?.task_id === t.id ? s!.start_at : null, trackedMs: trackedMs(ctx, t.id),
      follow: resolveFollow(ctx, t),
      scenario: scenario && {
        title: scenario.title, cards: siblings.length, done: siblings.filter((x) => x.status === 'done').length,
        parts: Math.max(...siblings.map((x) => x.part_index ?? 1)),
        remainingMinutes: siblings.filter((x) => x.status === 'open').reduce((n, x) => n + (x.estimate ?? 0), 0),
        earlier: siblings.filter((x) => x.status === 'done' && (x.notes || x.artifact)).map((x) => ({ title: x.title, notes: x.notes, artifact: x.artifact })),
      },
      review: plan && {
        mode: plan.mode, passed: plan.round, rounds: json<number[]>(plan.gaps, []).length,
        source: plan.source_title, sourceNotes: plan.source_notes, sourceArtifact: plan.source_artifact,
      },
      interruption: gap && s?.id === gap.sessionId ? { from: gap.from, to: gap.to } : null,
    };
    const top = eligible[0];
    const currentHard = !t.soft_due && t.due_at && t.due_at <= now + 2 * HOUR;
    if (top && (top.hardDue || top.priority === 'urgent') && !currentHard && t.priority !== 'urgent') {
      urgent = { id: top.task.id, title: top.task.title, reason: top.reason };
    }
  }
  const pin = f.pin_id ? ctx.db.get('SELECT id, title FROM task WHERE id = ?', f.pin_id) : null;
  const scopeName = f.scope.day ? 'Today’s plan' : f.scope.goalId ? ctx.db.get('SELECT title FROM goal WHERE id = ?', f.scope.goalId)?.title
    : f.scope.categoryId ? cats.find((c) => c.id === f.scope.categoryId)?.path
      : f.scope.areaId ? cats.find((c) => c.areaId === f.scope.areaId)?.area : null;
  const selected = f.selection ? ctx.db.all(`SELECT id, estimate FROM task WHERE status = 'open' AND id IN (${f.selection.map(Number).join(',') || 'NULL'})`) : [];
  return {
    revision: f.revision, state, current, urgent, notice: f.notice, zone: settings.zone, now, setupDone: settings.setupDone,
    next: pin ?? (eligible[0] ? { id: eligible[0].task.id, title: eligible[0].task.title } : null), pin,
    scope: { ...f.scope, name: scopeName ?? null, maxMinutes: f.max_minutes, showUnestimated: !!f.show_unestimated },
    day: {
      date: ctx.today(), planned: !!f.day?.taskIds,
      // Offered once, before the day is under way: nothing chosen or skipped yet, no timer running, and something to plan.
      offer: !f.day && settings.setupDone && !openSession(ctx) && (f.current_id !== null || eligible.length > 0)
        && !ctx.db.get("SELECT 1 FROM event WHERE action = 'end_day' AND local_date = ?", ctx.today()),
    },
    selection: f.selection && { total: f.selection.length, remaining: selected.length, minutes: selected.reduce((n, t) => n + (t.estimate ?? 0), 0) },
    counts: {
      eligible: eligible.length, waiting: group('waiting').length, blocked: group('blocked').length,
      filtered: group('filtered').length + group('unestimated').length, paused: group('paused').length,
      shelved: new Set(group('shelved').map((e) => topicKey(e.task))).size,
      reviewsDue: ctx.db.get<{ n: number }>(`SELECT count(*) n FROM task t JOIN followup_plan p ON p.id = t.plan_id
        WHERE t.status = 'open' AND p.status = 'active' AND t.due_at <= ?`, endOfDay(ctx.today(), settings.zone))!.n,
    },
    nextRelease: release ? { at: release.until!, title: release.task.title } : null,
    hiddenDeadlines: hidden, skipped: group('skipped')[0]?.task.title ?? null,
    blocked: state === 'blocked' ? group('blocked').slice(0, 5).map((e) => ({ id: e.task.id, title: e.task.title, reason: e.reason })) : [],
  };
}

export function viewQueue(ctx: Ctx, filter: { goalId?: number; categoryId?: number; tag?: string; maxMinutes?: number; kind?: string } = {}) {
  const f = readFocus(ctx);
  const cats = categories(ctx);
  const { eligible, excluded } = rank(ctx, f);
  const now = ctx.now();
  const goals = ctx.db.all('SELECT id, title FROM goal ORDER BY id DESC');
  const goalNames = new Map(goals.map((g) => [g.id, g.title]));
  const scenarios = new Map(ctx.db.all('SELECT id, title FROM scenario').map((s) => [s.id, s.title]));
  const keep = (t: Row) => (!filter.goalId || t.goal_id === filter.goalId) && (!filter.categoryId || t.category_id === filter.categoryId)
    && (!filter.tag || json<string[]>(t.tags, []).includes(filter.tag)) && (!filter.maxMinutes || (t.estimate !== null && t.estimate <= filter.maxMinutes))
    && (!filter.kind || t.kind === filter.kind);
  const shape = (t: Row) => ({ ...viewTask(ctx, t, cats), goal: goalNames.get(t.goal_id) ?? null, scenario: scenarios.get(t.scenario_id) ?? null });
  const lastSelected = new Map(ctx.db.all("SELECT task_id, max(at) at FROM event WHERE action IN ('selected', 'pulled') GROUP BY task_id").map((r) => [r.task_id, r.at]));
  return {
    revision: f.revision, currentId: f.current_id, pinId: f.pin_id,
    eligible: eligible.filter((r) => keep(r.task)).map((r, i) => ({
      ...shape(r.task), rank: i + 1, reason: r.reason, effectivePriority: r.priority, prioritySource: r.prioritySource, interview: r.interview,
      stale: now - Math.max(r.task.created_at, r.task.available_at ?? 0, lastSelected.get(r.task.id) ?? 0) > STALE_AFTER,
    })),
    excluded: excluded.filter((e) => keep(e.task)).map((e) => ({ ...shape(e.task), group: e.group, reason: e.reason, until: e.until })),
    goals: goals.map((g) => ({ id: g.id, title: g.title })),
  };
}
