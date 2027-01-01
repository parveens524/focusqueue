/** F5: recurring templates and their dated occurrences. */
import { AppError, Ctx, json } from './context.ts';
import type { Row } from './db.ts';
import { createTask, requireCategory, routineSteps, setRoutineSteps } from './tasks.ts';
import { addDays, isDate, isTime, localDate, toInstant, weekday } from './time.ts';

export interface RoutineInput {
  title: string; categoryId: number; days: number[]; startTime: string; duration?: number | null; deadlineTime?: string | null;
  startDate?: string; endDate?: string | null; missedPolicy?: 'expire' | 'carry'; active?: boolean; steps?: string[];
}

/** Never look back further than this after a long downtime. */
const MAX_CATCH_UP_DAYS = 366;

function validate(ctx: Ctx, r: RoutineInput): void {
  if (!r.title.trim()) throw new AppError(422, 'title_required', 'Name the routine');
  requireCategory(ctx, r.categoryId);
  if (!r.days.length || r.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new AppError(422, 'bad_days', 'Choose at least one weekday');
  if (!isTime(r.startTime)) throw new AppError(422, 'bad_time', 'Use a start time like 07:00');
  if (r.deadlineTime && (!isTime(r.deadlineTime) || r.deadlineTime <= r.startTime)) throw new AppError(422, 'bad_time', 'The deadline must be after the start time');
  if (r.startDate && !isDate(r.startDate)) throw new AppError(422, 'bad_date', 'Invalid start date');
  if (r.endDate && (!isDate(r.endDate) || (r.startDate && r.endDate < r.startDate))) throw new AppError(422, 'bad_date', 'Invalid end date');
}

const occursOn = (r: { days: number[]; startDate: string; endDate?: string | null }, date: string) =>
  date >= r.startDate && (!r.endDate || date <= r.endDate) && r.days.includes(weekday(date));

export function previewDates(ctx: Ctx, r: RoutineInput, count = 3): string[] {
  validate(ctx, r);
  const start = r.startDate ?? ctx.today();
  const out: string[] = [];
  for (let d = start > ctx.today() ? start : ctx.today(), i = 0; out.length < count && i < 60; d = addDays(d, 1), i++) {
    if (occursOn({ days: r.days, startDate: start, endDate: r.endDate }, d)) out.push(d);
  }
  return out;
}

export function saveRoutine(ctx: Ctx, id: number | null, input: RoutineInput): number {
  return ctx.db.tx(() => {
    const existing = id === null ? null : ctx.db.get('SELECT * FROM routine WHERE id = ?', id);
    if (id !== null && !existing) throw new AppError(404, 'routine_not_found', 'Routine not found');
    const r = { ...input, startDate: input.startDate ?? existing?.start_date ?? ctx.today() };
    validate(ctx, r);
    const row = {
      title: r.title.trim(), category_id: r.categoryId, days: JSON.stringify([...new Set(r.days)].sort()), start_time: r.startTime,
      duration: r.duration ?? null, deadline_time: r.deadlineTime ?? null, start_date: r.startDate, end_date: r.endDate ?? null,
      missed_policy: r.missedPolicy ?? 'expire', active: r.active === false ? 0 : 1,
    };
    if (id === null) id = ctx.db.insert('routine', { ...row, zone: ctx.zone });
    else {
      ctx.db.update('routine', id, row);
      // Editing the template changes future dates; days while it was paused are not "missed".
      if (!existing!.active && row.active) ctx.setValue(`routine:${id}`, addDays(ctx.today(), -1));
    }
    if (r.steps) setRoutineSteps(ctx, id, r.steps);
    // Today's open task follows its routine's steps and minutes. Other changes start with the next one.
    const open = ctx.db.get("SELECT id FROM task WHERE routine_id = ? AND status = 'open' AND scheduled_date = ?", id, localDate(ctx.now(), existing?.zone ?? ctx.zone));
    if (open && r.steps) ctx.db.run('UPDATE task SET checklist = ?, revision = revision + 1 WHERE id = ?', JSON.stringify(r.steps), open.id);
    if (open && row.duration !== existing?.duration) ctx.db.run('UPDATE task SET estimate = ?, done_when = ?, revision = revision + 1 WHERE id = ?', row.duration, doneWhen(row.duration), open.id);
    reconcileRoutines(ctx);
    return id;
  });
}

export const listRoutines = (ctx: Ctx) => ctx.db.all('SELECT * FROM routine ORDER BY active DESC, start_time, id').map((r) => ({
  id: r.id as number, title: r.title as string, categoryId: r.category_id as number, days: json<number[]>(r.days, []), startTime: r.start_time as string,
  duration: r.duration as number | null, deadlineTime: r.deadline_time as string | null, startDate: r.start_date as string, endDate: r.end_date as string | null,
  missedPolicy: r.missed_policy as 'expire' | 'carry', active: !!r.active, steps: routineSteps(ctx, r.id),
}));

const doneWhen = (minutes: number | null) => (minutes ? `Finish the planned ${minutes} minutes` : 'The routine is done');

function occurrence(ctx: Ctx, r: Row, date: string): number {
  return createTask(ctx, {
    title: r.title, doneWhen: doneWhen(r.duration),
    categoryId: r.category_id, estimate: r.duration, availableAt: toInstant(date, r.start_time, r.zone),
    dueAt: r.deadline_time ? toInstant(date, r.deadline_time, r.zone) : null, routineId: r.id, scheduledDate: date, checklist: routineSteps(ctx, r.id),
  });
}

function miss(ctx: Ctx, id: number, title: string, date: string): void {
  ctx.db.run("UPDATE task SET status = 'missed', closed_at = ?, revision = revision + 1 WHERE id = ?", ctx.now(), id);
  ctx.db.run('UPDATE focus SET pin_id = NULL WHERE pin_id = ?', id);
  ctx.event(id, 'missed', { title }, ctx.now(), date);
}

/**
 * Idempotent: one occurrence per routine and local date, enforced by a unique
 * index. Expires untouched past habits, records missed days, creates today's.
 */
export function reconcileRoutines(ctx: Ctx): void {
  ctx.db.tx(() => {
    const current = ctx.db.get('SELECT current_id FROM focus')!.current_id;
    for (const r of ctx.db.all('SELECT * FROM routine WHERE active = 1')) {
      const today = localDate(ctx.now(), r.zone);
      const expire = r.missed_policy === 'expire';
      if (expire) {
        for (const t of ctx.db.all(`SELECT id, title, scheduled_date FROM task WHERE routine_id = ? AND status = 'open' AND scheduled_date < ?
            AND NOT EXISTS (SELECT 1 FROM session s WHERE s.task_id = task.id)`, r.id, today)) {
          if (t.id !== current) miss(ctx, t.id, t.title, t.scheduled_date);
        }
      }
      const key = `routine:${r.id}`;
      const last = ctx.getValue<string>(key);
      const floor = addDays(today, -MAX_CATCH_UP_DAYS);
      let from = last ? addDays(last, 1) : r.start_date;
      if (from < floor) from = floor;
      const spec = { days: json<number[]>(r.days, []), startDate: r.start_date, endDate: r.end_date };
      const exists = (d: string) => ctx.db.get('SELECT 1 FROM task WHERE routine_id = ? AND scheduled_date = ?', r.id, d);
      for (let d = from; d < today; d = addDays(d, 1)) {
        if (!occursOn(spec, d) || exists(d)) continue;
        const id = occurrence(ctx, r, d);
        if (expire) miss(ctx, id, r.title, d);
      }
      // While an earlier occurrence is still the current card, hold today's back.
      const held = ctx.db.get('SELECT 1 FROM task WHERE id = ? AND routine_id = ? AND scheduled_date < ?', current, r.id, today);
      if (!held && occursOn(spec, today) && !exists(today)) occurrence(ctx, r, today);
      if (last !== addDays(today, -1)) ctx.setValue(key, addDays(today, -1));
    }
  });
}
