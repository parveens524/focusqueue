/**
 * F4 + F11: decides what can come next and in which order. Pure reads: nothing
 * here writes, and no model is involved. Every result carries its reason.
 */
import { Ctx, json, PRIORITIES, type Priority } from './context.ts';
import type { Row } from './db.ts';
import { boosting, label, matchInterview, minutesLeft, windowOf, type Interview, type Window } from './interviews.ts';
import { categories, type Category } from './tasks.ts';
import { DAY, HOUR, endOfDay, humanDuration, localDate, localTime } from './time.ts';

export interface Scope { areaId?: number; categoryId?: number; goalId?: number; day?: boolean }

/** The tasks picked for one date. A skipped plan has no tasks, and only records that it was offered. */
export interface DayPlan { date: string; minutes: number | null; taskIds: number[] | null }

export type ExcludedGroup = 'waiting' | 'blocked' | 'filtered' | 'paused' | 'unestimated' | 'skipped' | 'shelved';

export interface Ranked { task: Row; reason: string; priority: Priority; prioritySource: string; band: number; hardDue: boolean; interview: string | null; key: number[] }
export interface Excluded { task: Row; group: ExcludedGroup; reason: string; until: number | null }
export interface Ranking { eligible: Ranked[]; excluded: Excluded[] }

export interface Focus {
  current_id: number | null; pin_id: number | null; scope: Scope; selection: number[] | null;
  max_minutes: number | null; show_unestimated: number; skipped_id: number | null; suspended: number;
  reason: string | null; notice: string | null; revision: number;
  /** Today's plan, or null once its date has passed. */
  day: DayPlan | null;
}

export function readFocus(ctx: Ctx): Focus {
  const f = ctx.db.get('SELECT * FROM focus WHERE id = 1')!;
  const plan = ctx.getValue<DayPlan>('dayPlan');
  const day = plan?.date === ctx.today() ? plan : null;
  const scope = json<Scope>(f.scope, {});
  // Yesterday's plan must not keep filtering today.
  return { ...f, day, scope: scope.day && !day?.taskIds ? {} : scope, selection: json<number[] | null>(f.selection, null) } as Focus;
}

export function effectivePriority(t: Row, c: Category, now: number): { value: Priority; source: string } {
  if (t.priority) return { value: t.priority, source: 'set on this task' };
  if (c.override && c.overrideExpiresAt! > now) return { value: c.override, source: `temporary priority for ${c.name}` };
  if (c.priority) return { value: c.priority, source: `inherited from ${c.name}` };
  if (c.areaPriority) return { value: c.areaPriority, source: `inherited from ${c.area}` };
  return { value: 'normal', source: 'default' };
}

export function inScope(t: Row, c: Category, f: Pick<Focus, 'scope' | 'selection' | 'day'>): boolean {
  if (f.selection) return f.selection.includes(t.id);
  if (f.scope.day) return !!f.day?.taskIds?.includes(t.id);
  if (f.scope.areaId && c.areaId !== f.scope.areaId) return false;
  if (f.scope.categoryId && c.id !== f.scope.categoryId) return false;
  if (f.scope.goalId && t.goal_id !== f.scope.goalId) return false;
  return true;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function rank(ctx: Ctx, focus: Focus = readFocus(ctx)): Ranking {
  const now = ctx.now();
  const { zone, interviewBuffer, cardCap } = ctx.settings;
  const today = localDate(now, zone);
  const todayEnd = endOfDay(today, zone);
  const cats = new Map(categories(ctx).map((c) => [c.id, c]));
  const tasks = ctx.db.all(`SELECT t.*, s.title scenario_title, p.status plan_status,
      EXISTS (SELECT 1 FROM session x WHERE x.task_id = t.id) started,
      (SELECT a.outcome FROM attempt a WHERE a.plan_id = t.plan_id AND a.reversed = 0 ORDER BY a.id DESC LIMIT 1) last_outcome
    FROM task t LEFT JOIN scenario s ON s.id = t.scenario_id LEFT JOIN followup_plan p ON p.id = t.plan_id
    WHERE t.status = 'open' ORDER BY t.id`);
  const unmet = new Map<number, Row[]>();
  for (const d of ctx.db.all(`SELECT d.task_id, p.id, p.title, p.status, p.shelved FROM dependency d
      JOIN task p ON p.id = d.prereq_id WHERE p.status <> 'done'`)) {
    (unmet.get(d.task_id) ?? unmet.set(d.task_id, []).get(d.task_id)!).push(d);
  }

  const matches = interviewMatches(boosting(ctx), tasks, cats, unmet, now);
  const eligible: Ranked[] = [];
  const excluded: Excluded[] = [];
  const out = (task: Row, group: ExcludedGroup, reason: string, until: number | null = null) => excluded.push({ task, group, reason, until });

  for (const t of tasks) {
    if (t.id === focus.current_id) continue;
    const c = cats.get(t.category_id)!;
    if (t.shelved && !c.archived) { out(t, 'shelved', `In ${c.name}, not in your queue`); continue; }
    if (c.paused || c.archived) { out(t, 'paused', `${c.path} is ${c.archived ? 'archived' : 'paused'}`); continue; }
    if (t.plan_status === 'suspended') { out(t, 'blocked', 'The original task was reopened'); continue; }
    if (t.block_reason) { out(t, 'blocked', t.block_reason); continue; }
    const pre = unmet.get(t.id);
    if (pre) {
      const dead = pre.find((p) => p.status !== 'open');
      out(t, 'blocked', dead ? `Prerequisite “${dead.title}” was ${dead.status}. Remove or replace it.` : `Needs “${pre[0]!.title}” first${pre[0]!.shelved ? ', which is not in your queue' : ''}`);
      continue;
    }
    if (!inScope(t, c, focus)) { out(t, 'filtered', focus.selection ? 'Outside your current selection' : focus.scope.day ? 'Not in today’s plan' : 'Hidden by the current scope'); continue; }
    const until = Math.max(t.available_at ?? 0, t.snooze_until ?? 0);
    if (until > now) {
      out(t, 'waiting', `Waiting until ${localDate(until, zone) === today ? '' : `${localDate(until, zone)} `}${localTime(until, zone)}`, until);
      continue;
    }
    if (focus.max_minutes) {
      if (t.estimate === null && !focus.show_unestimated) { out(t, 'unestimated', 'No estimate while a time limit is active'); continue; }
      if (t.estimate !== null && t.estimate > focus.max_minutes) { out(t, 'filtered', `Longer than ${focus.max_minutes} minutes`); continue; }
    }
    if (t.id === focus.skipped_id) { out(t, 'skipped', 'Skipped once'); continue; }

    const p = effectivePriority(t, c, now);
    const due: number | null = t.due_at;
    const band = due === null ? 3 : due < now ? 0 : due - now <= 2 * HOUR ? 1 : due <= todayEnd ? 2 : 3;
    const hardDue = !t.soft_due && band <= 1;

    // Interview tiers: 1 = within 24 h, 2 = 24–72 h, 3 = everything else.
    let tier = 3;
    let crunch = 0;
    let start = Number.MAX_SAFE_INTEGER;
    let weak = 1;
    let interview: string | null = null;
    const m = matches.get(t.id);
    if (m) {
      const revision = t.kind === 'review';
      const missed = t.last_outcome === 'helped' || t.last_outcome === 'failed';
      const fits = t.estimate === null ? revision : t.estimate <= minutesLeft(m.interview, now, interviewBuffer);
      const longNew = !revision && !t.started && (t.estimate ?? 0) > cardCap;
      if (m.window !== 'day' || (fits && !longNew)) {
        tier = m.window === 'day' ? 1 : m.window === 'three' ? 2 : 3;
        start = m.interview.startAt!;
        weak = missed ? 0 : 1;
        if (m.window === 'day') crunch = missed ? 0 : revision ? 1 : 2;
        interview = `${label(m.interview)} in ${humanDuration(start - now)}, matches ${m.why}`;
      }
    }

    eligible.push({
      task: t, priority: p.value, prioritySource: p.source, band, hardDue, interview, reason: '',
      key: [
        hardDue ? 0 : 1, hardDue ? band : 0,
        tier, tier < 3 ? start : 0, tier < 3 ? crunch : 0, tier < 3 ? weak : 0,
        band, start, weak,
        PRIORITIES.indexOf(p.value), due ?? Number.MAX_SAFE_INTEGER, t.batch_at, t.position, t.id,
      ],
    });
  }
  eligible.sort(compare);
  explain(eligible, now, zone);
  return { eligible, excluded };
}

function compare(a: Ranked, b: Ranked): number {
  for (let i = 0; i < a.key.length; i++) {
    const d = a.key[i]! - b.key[i]!;
    if (d) return d;
  }
  return 0;
}

/** Names the rule that actually decided each position. */
function explain(list: Ranked[], now: number, zone: string): void {
  const ties = new Map<string, number>();
  const group = (r: Ranked) => r.key.slice(0, 11).join();
  for (const r of list) ties.set(group(r), (ties.get(group(r)) ?? 0) + 1);
  const seen = new Set<string>();
  for (const r of list) {
    const due: number | null = r.task.due_at;
    const parts: string[] = [];
    if (r.interview && !r.hardDue) parts.push(r.interview);
    if (due !== null && r.band === 0) parts.push(`Overdue by ${humanDuration(now - due)}`);
    else if (due !== null && r.band === 1) parts.push(`Due in ${humanDuration(due - now)}`);
    else if (due !== null && r.band === 2) parts.push(`Due today by ${localTime(due, zone)}`);
    if (!parts.length || (r.band === 3 && !r.interview)) parts.push(`${cap(r.priority)} priority, ${r.prioritySource}`);
    const n = ties.get(group(r))!;
    if (n > 1 && !seen.has(group(r))) parts.push(`First of ${n} equal tasks`);
    seen.add(group(r));
    r.reason = `${parts.join('. ')}.`;
  }
}

interface Match { interview: Interview; window: Window; why: string }

function interviewMatches(list: Interview[], tasks: Row[], cats: Map<number, Category>, unmet: Map<number, Row[]>, now: number): Map<number, Match> {
  const out = new Map<number, Match>();
  if (!list.length) return out;
  // `list` is sorted by start, so the first match is the nearest interview.
  for (const t of tasks) {
    const category = cats.get(t.category_id)!.name;
    for (const interview of list) {
      const why = matchInterview(interview, { ...(t as any), category });
      if (why) { out.set(t.id, { interview, window: windowOf(interview, now), why }); break; }
    }
  }
  // The next prerequisite of a matching task is worth as much as the task itself.
  const stack = [...out.keys()];
  while (stack.length) {
    const id = stack.pop()!;
    for (const p of unmet.get(id) ?? []) {
      if (!out.has(p.id)) {
        out.set(p.id, { ...out.get(id)!, why: `a prerequisite for ${out.get(id)!.why}` });
        stack.push(p.id);
      }
    }
  }
  return out;
}

export const STALE_AFTER = 7 * DAY;
