/** What fits into the time someone has. Pure, so the browser can recalculate as they change it. */
export interface Fits { id: number; estimate: number | null; dueToday: boolean; needs: number[] }

/** Used for tasks without an estimate, so they still take up room in a plan. */
export const ASSUMED_MINUTES = 25;
export const size = (t: { estimate: number | null }) => t.estimate ?? ASSUMED_MINUTES;

/** Takes tasks in the order given, today's deadlines first, and only after whatever they need. */
export function suggest(tasks: Fits[], minutes: number): number[] {
  const got = new Set<number>();
  let left = minutes;
  for (const list of [tasks.filter((t) => t.dueToday), tasks]) {
    for (const t of list) {
      if (got.has(t.id) || size(t) > left || !t.needs.every((n) => got.has(n))) continue;
      got.add(t.id);
      left -= size(t);
    }
  }
  return tasks.filter((t) => got.has(t.id)).map((t) => t.id);
}

/** Ticking a task also ticks what it needs. Clearing one also clears what depends on it. */
export function toggle(tasks: Fits[], picked: number[], id: number): number[] {
  const out = new Set(picked);
  const stack = [id];
  if (out.has(id)) {
    while (stack.length) {
      const gone = stack.pop()!;
      out.delete(gone);
      stack.push(...tasks.filter((t) => out.has(t.id) && t.needs.includes(gone)).map((t) => t.id));
    }
  } else {
    while (stack.length) {
      const add = stack.pop()!;
      if (out.has(add)) continue;
      out.add(add);
      stack.push(...(tasks.find((t) => t.id === add)?.needs ?? []));
    }
  }
  return tasks.filter((t) => out.has(t.id)).map((t) => t.id);
}
