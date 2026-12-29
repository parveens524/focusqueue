/**
 * F7: follow-ups and spaced revision. Completing and revising are separate
 * facts: the original stays done, and one linked future task exists at a time.
 */
import { AppError, Ctx, json, type Follow } from './context.ts';
import type { Row } from './db.ts';
import { categories, createTask, getTask, viewTask } from './tasks.ts';
import { addDays, endOfDay, isDate, localDate, startOfDay } from './time.ts';

export const FALLBACK_PROMPT = 'Repeat the original task from memory, then compare your result with the completion criteria.';
const REVIEW_MINUTES = 15;

export type Outcome = 'recalled' | 'helped' | 'failed';
export interface Scheduled { planId: number; taskId: number | null; date: string | null; mode: 'series' | 'one' }

/** Task, then category, then area, then global default. Habits never spawn follow-ups by default. */
export function resolveFollow(ctx: Ctx, t: Row): Follow {
  const own = json<Follow | null>(t.follow, null);
  if (own) return own;
  if (t.routine_id || t.kind !== 'task') return { mode: 'none' };
  const c = categories(ctx).find((x) => x.id === t.category_id)!;
  return c.follow ?? c.areaFollow ?? ctx.settings.follow;
}

export function validateFollow(f: Follow): Follow {
  const ok = f.mode === 'none' || (f.mode === 'one' && Number.isInteger(f.days) && f.days > 0)
    || (f.mode === 'series' && f.gaps.length > 0 && f.gaps.length <= 12 && f.gaps.every((g) => Number.isInteger(g) && g > 0 && g <= 730));
  if (!ok) throw new AppError(422, 'bad_follow_up', 'Follow-up gaps must be whole days greater than zero');
  return f;
}

const openCards = (ctx: Ctx, scenarioId: number) =>
  ctx.db.get<{ n: number }>("SELECT count(*) n FROM task WHERE scenario_id = ? AND status = 'open'", scenarioId)!.n;

const successorOf = (ctx: Ctx, planId: number) =>
  ctx.db.get("SELECT * FROM task WHERE plan_id = ? AND status = 'open'", planId);

function createSuccessor(ctx: Ctx, plan: Row, date: string): number {
  const source = getTask(ctx, plan.task_id);
  const scenario = plan.scenario_id ? ctx.db.get('SELECT title FROM scenario WHERE id = ?', plan.scenario_id) : undefined;
  const title = scenario?.title ?? source.title;
  const series = plan.mode === 'series';
  return createTask(ctx, {
    title: series ? `Review: ${title}` : `Follow up: ${title}`,
    description: plan.prompt ?? (series ? FALLBACK_PROMPT : `Check the outcome of “${title}”.`),
    doneWhen: series ? 'You attempted it from memory and recorded how it went' : 'You know the outcome',
    kind: series ? 'review' : 'followup', categoryId: source.category_id, goalId: source.goal_id,
    tags: json(source.tags, []), estimate: series ? REVIEW_MINUTES : null,
    availableAt: startOfDay(date, plan.zone), dueAt: endOfDay(date, plan.zone), softDue: true,
    planId: plan.id, round: plan.round,
  });
}

/** Called inside the completion transaction. Returns what was scheduled, if anything. */
export function scheduleAfterCompletion(ctx: Ctx, t: Row, override?: Follow, prompt?: string): Scheduled | null {
  if (t.kind !== 'task') return null;
  const today = ctx.today();
  const lastCard = t.scenario_id !== null && openCards(ctx, t.scenario_id) === 0;

  // Recompleting a reopened source resumes its chain instead of starting another.
  const suspended = ctx.db.get(`SELECT * FROM followup_plan WHERE status = 'suspended'
    AND (task_id = ? OR (scenario_id IS NOT NULL AND scenario_id = ?)) ORDER BY id DESC LIMIT 1`, t.id, t.scenario_id);
  if (suspended && (suspended.task_id === t.id && !suspended.scenario_id || lastCard)) {
    ctx.db.update('followup_plan', suspended.id, { status: 'active' });
    const next = successorOf(ctx, suspended.id);
    const attempted = ctx.db.get('SELECT 1 FROM attempt WHERE plan_id = ? AND reversed = 0', suspended.id);
    if (next && !attempted) {
      const date = addDays(today, json<number[]>(suspended.gaps, [1])[0]!);
      ctx.db.update('task', next.id, { available_at: startOfDay(date, suspended.zone), due_at: endOfDay(date, suspended.zone) });
      return { planId: suspended.id, taskId: next.id, date, mode: suspended.mode };
    }
    const taskId = next?.id ?? createSuccessor(ctx, suspended, addDays(today, 1));
    return { planId: suspended.id, taskId, date: localDate(getTask(ctx, taskId).due_at, suspended.zone), mode: suspended.mode };
  }

  // An intermediate card gets a review only when the user asked for one on that card.
  const explicit = override ?? json<Follow | null>(t.follow, null);
  if (t.scenario_id !== null && !lastCard && !explicit) return null;
  const follow = validateFollow(override ?? resolveFollow(ctx, t));
  if (follow.mode === 'none') return null;
  const scenarioId = lastCard ? t.scenario_id : null;
  if (scenarioId && ctx.db.get("SELECT 1 FROM followup_plan WHERE scenario_id = ? AND status <> 'stopped'", scenarioId)) return null;

  const gaps = follow.mode === 'series' ? follow.gaps : [follow.days];
  const suggested = scenarioId ? ctx.db.get('SELECT review_prompt FROM scenario WHERE id = ?', scenarioId)?.review_prompt : null;
  const planId = ctx.db.insert('followup_plan', {
    task_id: t.id, scenario_id: scenarioId, mode: follow.mode, gaps: JSON.stringify(gaps), zone: ctx.zone, prompt: prompt?.trim() || suggested || null,
  });
  const date = addDays(today, gaps[0]!);
  const taskId = createSuccessor(ctx, ctx.db.get('SELECT * FROM followup_plan WHERE id = ?', planId)!, date);
  return { planId, taskId, date, mode: follow.mode };
}

/** Records one attempt and creates the next review in the same transaction. */
export function recordAttempt(ctx: Ctx, t: Row, outcome: Outcome, notes = ''): Scheduled {
  if (t.kind !== 'review' || t.status !== 'open') throw new AppError(422, 'not_a_review', 'This is not an open review');
  const plan = ctx.db.get('SELECT * FROM followup_plan WHERE id = ?', t.plan_id)!;
  const now = ctx.now();
  const today = ctx.today();
  const gaps = json<number[]>(plan.gaps, [1]);
  const event = ctx.event(t.id, 'review', {
    title: t.title, category: categories(ctx).find((c) => c.id === t.category_id)!.path, categoryId: t.category_id, goalId: t.goal_id,
    outcome, round: plan.round, notes,
  });
  ctx.db.insert('attempt', {
    plan_id: plan.id, task_id: t.id, round: plan.round, due_at: t.due_at, at: now, local_date: today, outcome, notes, event_id: event,
  });
  ctx.db.update('task', t.id, { status: 'done', closed_at: now, notes: notes || t.notes, revision: t.revision + 1 });
  const round = plan.round + (outcome === 'recalled' ? 1 : 0);
  if (round >= gaps.length) {
    ctx.db.update('followup_plan', plan.id, { round, status: 'completed' });
    return { planId: plan.id, taskId: null, date: null, mode: 'series' };
  }
  ctx.db.update('followup_plan', plan.id, { round, status: 'active' });
  const date = addDays(today, outcome === 'recalled' ? gaps[round]! : 1);
  return { planId: plan.id, taskId: createSuccessor(ctx, { ...plan, round }, date), date, mode: 'series' };
}

const started = (ctx: Ctx, id: number) =>
  !!ctx.db.get('SELECT 1 FROM session WHERE task_id = ?', id) || ctx.db.get('SELECT current_id FROM focus')!.current_id === id;

/** Undo of an attempt. Removes an untouched successor; keeps one that has already been worked on. */
export function reverseAttempt(ctx: Ctx, t: Row, keepLater: boolean): { reopened: boolean } {
  const attempt = ctx.db.get('SELECT * FROM attempt WHERE task_id = ? AND reversed = 0 ORDER BY id DESC LIMIT 1', t.id);
  if (!attempt) throw new AppError(409, 'nothing_to_undo', 'This review has no attempt to undo');
  const next = successorOf(ctx, attempt.plan_id);
  const laterAttempt = ctx.db.get('SELECT 1 FROM attempt WHERE plan_id = ? AND reversed = 0 AND id > ?', attempt.plan_id, attempt.id);
  const later = laterAttempt || (next && started(ctx, next.id));
  if (later && !keepLater) {
    throw new AppError(409, 'needs_reconciliation', 'A later review was already started. Keep it and only remove this attempt’s credit?');
  }
  ctx.db.update('attempt', attempt.id, { reversed: 1 });
  if (later) return { reopened: false };
  if (next) removeTask(ctx, next.id);
  ctx.db.update('followup_plan', attempt.plan_id, { round: attempt.round, status: 'active' });
  return { reopened: true };
}

/** Only for tasks nobody has worked on. */
export function removeTask(ctx: Ctx, id: number): void {
  ctx.db.run('UPDATE focus SET pin_id = NULL WHERE pin_id = ?', id);
  ctx.db.run('UPDATE event SET task_id = NULL WHERE task_id = ?', id);
  ctx.db.run('UPDATE daily_slot SET task_id = NULL WHERE task_id = ?', id);
  ctx.db.run('DELETE FROM task WHERE id = ?', id);
}

export function suspendChain(ctx: Ctx, t: Row): void {
  ctx.db.run(`UPDATE followup_plan SET status = 'suspended' WHERE status = 'active'
    AND (task_id = ? OR (scenario_id IS NOT NULL AND scenario_id = ?))`, t.id, t.scenario_id);
}

export type FollowPatch = { follow?: Follow; date?: string; stop?: boolean; prompt?: string; again?: boolean };

/** Edit "After completion" before Done, or change, move or stop an existing chain after it. */
export function patchFollow(ctx: Ctx, taskId: number, p: FollowPatch): void {
  ctx.db.tx(() => {
    let t = getTask(ctx, taskId);
    const plan = ctx.db.get(`SELECT * FROM followup_plan WHERE id = ? OR task_id = ? OR (scenario_id IS NOT NULL AND scenario_id = ?)
      ORDER BY id DESC LIMIT 1`, t.plan_id, t.id, t.scenario_id);
    if (t.status === 'open' && t.kind === 'task') {
      if (p.follow) ctx.db.update('task', t.id, { follow: JSON.stringify(validateFollow(p.follow)), revision: t.revision + 1 });
      return;
    }
    if (p.stop || p.follow?.mode === 'none') {
      if (!plan) return;
      const next = successorOf(ctx, plan.id);
      if (next) {
        if (started(ctx, next.id)) throw new AppError(409, 'review_in_progress', 'Finish or leave the current review before stopping the series');
        removeTask(ctx, next.id);
      }
      ctx.db.update('followup_plan', plan.id, { status: 'stopped' });
      return;
    }
    if (p.follow || p.again) {
      const live = plan && ['active', 'suspended'].includes(plan.status);
      if (live) {
        // Change gaps in place so history and rounds passed survive.
        if (p.follow?.mode !== plan.mode) throw new AppError(409, 'plan_active', 'Stop the current series before choosing a different kind of follow-up');
        const gaps = p.follow!.mode === 'series' ? p.follow!.gaps : [(p.follow as { days: number }).days];
        validateFollow(p.follow!);
        if (gaps.length <= plan.round) throw new AppError(422, 'bad_follow_up', `${plan.round} round(s) already passed; keep more rounds than that`);
        ctx.db.update('followup_plan', plan.id, { gaps: JSON.stringify(gaps) });
        return;
      }
      if (t.kind !== 'task') t = getTask(ctx, plan!.task_id);
      if (t.status !== 'done') throw new AppError(409, 'source_open', 'Complete the original task first');
      if (plan?.scenario_id) ctx.db.update('followup_plan', plan.id, { status: 'stopped' });
      scheduleAfterCompletion(ctx, t, p.follow ?? { mode: 'series', gaps: json(plan!.gaps, [1, 3, 7, 14]) }, p.prompt ?? plan?.prompt);
      return;
    }
    if (!plan) throw new AppError(404, 'no_follow_up', 'This task has no follow-up');
    if (p.prompt !== undefined) {
      ctx.db.update('followup_plan', plan.id, { prompt: p.prompt.trim() || null });
      ctx.db.run("UPDATE task SET description = ? WHERE plan_id = ? AND status = 'open'", p.prompt.trim() || FALLBACK_PROMPT, plan.id);
    }
    if (p.date !== undefined) moveFollowUp(ctx, plan, p.date);
  });
}

/** Same item, new date. Also how "Still waiting" works. */
export function moveFollowUp(ctx: Ctx, plan: Row, date: string): void {
  if (!isDate(date) || date < ctx.today()) throw new AppError(422, 'bad_date', 'Choose today or a later date');
  const next = successorOf(ctx, plan.id);
  if (!next) throw new AppError(409, 'no_pending_review', 'There is no pending review to move');
  ctx.db.update('task', next.id, {
    available_at: startOfDay(date, plan.zone), due_at: endOfDay(date, plan.zone), snooze_until: null, revision: next.revision + 1,
  });
}

export type ReviewState = 'never' | 'upcoming' | 'due' | 'overdue' | 'practice' | 'completed' | 'stopped' | 'suspended';

export function listReviews(ctx: Ctx, filter: { taskId?: number; categoryId?: number } = {}) {
  const now = ctx.now();
  const today = ctx.today();
  const cats = categories(ctx);
  const attempts = Map.groupBy(ctx.db.all('SELECT * FROM attempt WHERE reversed = 0 ORDER BY id'), (a) => a.plan_id as number);
  const open = new Map(ctx.db.all("SELECT * FROM task WHERE plan_id IS NOT NULL AND status = 'open'").map((t) => [t.plan_id as number, t]));
  return ctx.db.all(`SELECT p.*, t.title task_title, t.category_id, t.closed_at, t.notes source_notes, t.artifact, t.scenario_id t_scenario, s.title scenario_title
      FROM followup_plan p JOIN task t ON t.id = p.task_id LEFT JOIN scenario s ON s.id = p.scenario_id ORDER BY p.id DESC`)
    .filter((p) => (!filter.taskId || p.task_id === filter.taskId || open.get(p.id)?.id === filter.taskId)
      && (!filter.categoryId || p.category_id === filter.categoryId))
    .map((p) => {
      const next = open.get(p.id);
      const past = attempts.get(p.id) ?? [];
      const last = past.at(-1);
      const gaps = json<number[]>(p.gaps, []);
      const dueDate: string | null = next ? localDate(next.due_at, p.zone) : null;
      const states: ReviewState[] = [];
      if (p.status !== 'active') states.push(p.status);
      else {
        if (!past.length) states.push('never');
        if (last && last.outcome !== 'recalled') states.push('practice');
        if (next) states.push(next.due_at < now ? 'overdue' : dueDate! > today ? 'upcoming' : 'due');
      }
      // Projections assume every future review succeeds on time.
      const projected: { round: number; date: string }[] = [];
      if (dueDate && p.mode === 'series' && p.status === 'active') {
        let d = dueDate < today ? today : dueDate;
        for (let r = p.round + 1; r < gaps.length; r++) projected.push({ round: r + 1, date: (d = addDays(d, gaps[r]!)) });
      }
      return {
        id: p.id, mode: p.mode as 'series' | 'one', status: p.status as string, states, taskId: p.task_id,
        title: p.scenario_title ?? p.task_title, category: cats.find((c) => c.id === p.category_id)!.path, categoryId: p.category_id,
        prompt: p.prompt ?? (p.mode === 'series' ? FALLBACK_PROMPT : null), sourceNotes: p.source_notes, artifact: p.artifact,
        originalDone: p.closed_at ? localDate(p.closed_at, p.zone) : null, gaps, passed: p.round, rounds: gaps.length,
        lastAttempt: last ? { date: last.local_date, outcome: last.outcome as Outcome } : null,
        lastRecalled: past.findLast((a) => a.outcome === 'recalled')?.local_date ?? null,
        nextTask: next ? viewTask(ctx, next, cats) : null, nextDue: dueDate, projected,
        history: past.map((a) => ({
          id: a.id, taskId: a.task_id, date: a.local_date, round: a.round + 1, outcome: a.outcome as Outcome, notes: a.notes,
          due: a.due_at ? localDate(a.due_at, p.zone) : null,
        })),
      };
    });
}
