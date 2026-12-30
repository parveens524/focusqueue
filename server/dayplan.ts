/** "What fits today?": everything that could be done today, in order, and the plan chosen from it. */
import { Ctx } from './context.ts';
import type { Row } from './db.ts';
import type { Fits } from './fit.ts';
import { rank, readFocus } from './selection.ts';
import { categories } from './tasks.ts';
import { endOfDay } from './time.ts';

export interface Candidate extends Fits { title: string; area: string; category: string; why: string }

export function viewDayPlan(ctx: Ctx) {
  const f = readFocus(ctx);
  const now = ctx.now();
  const todayEnd = endOfDay(ctx.today(), ctx.zone);
  const cats = new Map(categories(ctx).map((c) => [c.id, c]));
  // A filter or a skipped card must not hide work from the plan.
  const { eligible, excluded } = rank(ctx, { ...f, current_id: null, scope: {}, selection: null, max_minutes: null, skipped_id: null });
  const shape = (t: Row, why: string, needs: number[]): Candidate => {
    const c = cats.get(t.category_id)!;
    return { id: t.id, title: t.title, estimate: t.estimate, area: c.area, category: c.name, dueToday: t.due_at !== null && t.due_at <= todayEnd, needs, why };
  };
  const out = eligible.map((r) => shape(r.task, r.band < 3 || r.interview ? r.reason.split('. ')[0]!.replace(/\.$/, '') : cats.get(r.task.category_id)!.name, []));

  // A task that needs another one can still be done today, right after it.
  const later = excluded.filter((e) => e.group === 'blocked' && !e.task.block_reason && e.task.plan_status !== 'suspended' && Math.max(e.task.available_at ?? 0, e.task.snooze_until ?? 0) <= now)
    .map((e) => ({ task: e.task, needs: ctx.db.all("SELECT p.id, p.title FROM dependency d JOIN task p ON p.id = d.prereq_id WHERE d.task_id = ? AND p.status <> 'done'", e.task.id) }));
  for (let moved = true; moved;) {
    moved = false;
    for (const l of [...later]) {
      const at = l.needs.map((n) => out.findIndex((c) => c.id === n.id));
      if (at.includes(-1)) continue;
      const last = Math.max(...at);
      out.splice(last + 1, 0, shape(l.task, `After “${out[last]!.title}”`, l.needs.map((n) => n.id as number)));
      later.splice(later.indexOf(l), 1);
      moved = true;
    }
  }
  const next = excluded.filter((e) => e.group === 'waiting' && e.until! <= todayEnd).sort((a, b) => a.until! - b.until!)[0];
  const chosen = new Set(f.day?.taskIds ?? []);
  return {
    minutes: f.day?.minutes ?? null, picked: out.filter((c) => chosen.has(c.id)).map((c) => c.id), candidates: out,
    next: next ? { title: next.task.title as string, at: next.until! } : null,
  };
}
