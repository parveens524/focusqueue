/** F6: Today and history. Everything is derived from events, attempts and sessions. */
import { AppError, Ctx, json } from './context.ts';
import type { Row } from './db.ts';
import { categories } from './tasks.ts';
import { addDays, DAY, isDate, localTime, MINUTE, splitByDay, startOfDay } from './time.ts';

export interface HistoryFilter { areaId?: number; categoryId?: number; goalId?: number }

export interface HistoryItem {
  taskId: number | null; title: string; at: number; time: string; category: string; notes: string; minutes: number | null;
  outcome?: string; reason?: string; status?: string;
}

export function viewDay(ctx: Ctx, date: string, filter: HistoryFilter = {}) {
  if (!isDate(date)) throw new AppError(422, 'bad_date', 'Use a date like 2026-12-29');
  const zone = ctx.zone;
  const cats = categories(ctx);

  // Tracked time by task for this local day. Overlong sessions split at midnight.
  const from = startOfDay(date, zone);
  const to = startOfDay(addDays(date, 1), zone);
  const tracked = new Map<number, number>();
  for (const s of ctx.db.all('SELECT * FROM session WHERE start_at < ? AND coalesce(end_at, ?) > ?', to, ctx.now(), from)) {
    for (const d of splitByDay(s.start_at, s.end_at ?? ctx.now(), zone)) {
      if (d.date === date) tracked.set(s.task_id, (tracked.get(s.task_id) ?? 0) + d.ms);
    }
  }

  const events = ctx.db.all(`SELECT e.*, t.notes task_notes, t.status task_status, t.category_id, t.goal_id FROM event e LEFT JOIN task t ON t.id = e.task_id
    WHERE e.local_date = ? AND e.reversed_by IS NULL AND e.action IN ('done','review','later','missed','canceled','blocked','still_waiting') ORDER BY e.at, e.id`, date);
  const visible = (e: Row): boolean => {
    const snap = json<Row>(e.snapshot, {});
    const categoryId = snap.categoryId ?? e.category_id;
    const c = cats.find((x) => x.id === categoryId);
    return (!filter.categoryId || categoryId === filter.categoryId) && (!filter.areaId || c?.areaId === filter.areaId)
      && (!filter.goalId || (snap.goalId ?? e.goal_id) === filter.goalId);
  };
  const item = (e: Row): HistoryItem => {
    const snap = json<Row>(e.snapshot, {});
    const ms = e.task_id === null ? undefined : tracked.get(e.task_id);
    return {
      taskId: e.task_id, title: snap.title ?? 'Removed task', at: e.at, time: localTime(e.at, zone),
      category: snap.category ?? cats.find((c) => c.id === (snap.categoryId ?? e.category_id))?.path ?? '',
      notes: snap.notes ?? e.task_notes ?? '', minutes: ms === undefined ? null : Math.round(ms / MINUTE),
      ...(snap.outcome ? { outcome: snap.outcome } : {}), ...(snap.reason ? { reason: snap.reason } : {}), status: e.task_status ?? undefined,
    };
  };
  const shown = events.filter(visible);
  const of = (action: string) => shown.filter((e) => e.action === action);
  const kind = (e: Row) => json<Row>(e.snapshot, {}).kind;
  const completed = of('done').filter((e) => kind(e) !== 'followup').map(item);
  const followups = of('done').filter((e) => kind(e) === 'followup').map(item);
  const reviews = of('review').map(item);
  const finished = new Set([...of('done'), ...of('review')].map((e) => e.task_id));
  const once = (rows: Row[]) => [...new Map(rows.filter((e) => !finished.has(e.task_id)).map((e) => [e.task_id, e])).values()].map(item);

  const taskVisible = (id: number) => {
    if (!filter.areaId && !filter.categoryId && !filter.goalId) return true;
    const t = ctx.db.get('SELECT t.category_id, t.goal_id, c.area_id FROM task t JOIN category c ON c.id = t.category_id WHERE t.id = ?', id)!;
    return (!filter.areaId || t.area_id === filter.areaId) && (!filter.categoryId || t.category_id === filter.categoryId) && (!filter.goalId || t.goal_id === filter.goalId);
  };
  let trackedMs = 0;
  const sessions: { taskId: number; title: string; category: string; minutes: number }[] = [];
  for (const [id, ms] of tracked) {
    if (!taskVisible(id)) continue;
    trackedMs += ms;
    const t = ctx.db.get('SELECT title, category_id FROM task WHERE id = ?', id)!;
    sessions.push({ taskId: id, title: t.title, category: cats.find((c) => c.id === t.category_id)?.path ?? '', minutes: Math.round(ms / MINUTE) });
  }

  return {
    date, zone, isToday: date === ctx.today(), completed, followups, reviews,
    deferred: once([...of('later'), ...of('still_waiting')]), missed: once(of('missed')), canceled: once(of('canceled')), blocked: once(of('blocked')),
    sessions, slots: ctx.db.all('SELECT s.*, t.title FROM daily_slot s LEFT JOIN task t ON t.id = s.task_id WHERE s.local_date = ? ORDER BY s.rowid', date)
      .map((s) => ({ target: s.target, taskId: s.task_id, title: s.title, status: s.status, reason: s.reason })),
    reviewSummary: reviewSummary(ctx, from, to, filter),
    totals: { completed: completed.length, followups: followups.length, attempts: reviews.length,
      recalled: reviews.filter((r) => r.outcome === 'recalled').length, trackedMinutes: Math.round(trackedMs / MINUTE) },
  };
}

/** Counts unique review items that were due on the day; overdue carryover is separate. */
function reviewSummary(ctx: Ctx, from: number, to: number, filter: HistoryFilter) {
  const rows = ctx.db.all(`SELECT t.id, t.status, t.due_at, t.category_id, t.goal_id, c.area_id,
      (SELECT outcome FROM attempt a WHERE a.task_id = t.id AND a.reversed = 0) outcome
    FROM task t JOIN category c ON c.id = t.category_id JOIN followup_plan p ON p.id = t.plan_id
    WHERE t.kind = 'review' AND t.due_at >= ? AND t.due_at < ? AND t.status <> 'canceled' AND p.status <> 'suspended'`, from - 366 * DAY, to)
    .filter((t) => (!filter.areaId || t.area_id === filter.areaId) && (!filter.categoryId || t.category_id === filter.categoryId) && (!filter.goalId || t.goal_id === filter.goalId));
  const due = rows.filter((t) => t.due_at >= from);
  return {
    due: due.length, attempted: due.filter((t) => t.outcome).length, recalled: due.filter((t) => t.outcome === 'recalled').length,
    untouched: due.filter((t) => !t.outcome).length, overdue: rows.filter((t) => t.due_at < from && t.status === 'open').length,
  };
}

export type Day = ReturnType<typeof viewDay>;

export function range(ctx: Ctx, from: string, to: string, filter: HistoryFilter = {}): Day[] {
  if (!isDate(from) || !isDate(to) || to < from) throw new AppError(422, 'bad_range', 'Choose a valid date range');
  const out: Day[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (out.length >= 366) throw new AppError(422, 'range_too_long', 'Export at most a year at a time');
    out.push(viewDay(ctx, d, filter));
  }
  return out;
}

const sections = (d: Day): [string, HistoryItem[]][] => [
  ['Completed', d.completed], ['Follow-up', d.followups], ['Review', d.reviews],
  ['Deferred', d.deferred], ['Missed', d.missed], ['Canceled', d.canceled], ['Blocked', d.blocked],
];
const credit = new Set(['Completed', 'Follow-up', 'Review']);
const minutes = (i: HistoryItem) => (i.minutes === null ? 'Untracked' : `${i.minutes} min`);

export function toMarkdown(days: Day[]): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  return days.map((d) => {
    const lines = [`# ${d.date}`, ''];
    for (const [name, items] of sections(d)) {
      if (!items.length) continue;
      lines.push(`## ${name}`, '', credit.has(name) ? '| Time | Task | Category | Tracked | Outcome | Notes |' : '| Time | Task | Category | Reason |',
        credit.has(name) ? '|---|---|---|---:|---|---|' : '|---|---|---|---|');
      for (const i of items) {
        lines.push(credit.has(name)
          ? `| ${i.time} | ${cell(i.title)} | ${cell(i.category)} | ${minutes(i)} | ${i.outcome ?? ''} | ${cell(i.notes)} |`
          : `| ${i.time} | ${cell(i.title)} | ${cell(i.category)} | ${cell(i.reason ?? '')} |`);
      }
      lines.push('');
    }
    lines.push(`**${d.totals.completed} completed · ${d.totals.trackedMinutes} minutes tracked · ${d.deferred.length} deferred**`, '');
    return lines.join('\n');
  }).join('\n');
}

export function toCsv(days: Day[]): string {
  // A leading quote stops spreadsheets from running a title as a formula.
  const cell = (v: string | number | null | undefined) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['date', 'section', 'time', 'task', 'category', 'tracked_minutes', 'outcome', 'reason', 'notes'].join(',')];
  for (const d of days) {
    for (const [name, items] of sections(d)) {
      for (const i of items) rows.push([d.date, name, i.time, i.title, i.category, credit.has(name) ? i.minutes : null, i.outcome, i.reason, i.notes].map(cell).join(','));
    }
  }
  return `${rows.join('\r\n')}\r\n`;
}
