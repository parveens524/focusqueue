import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Ctx } from '../server/context.ts';
import { Store } from '../server/db.ts';
import { act, reconcile, viewFocus, type ActionOptions, type Action } from '../server/focus.ts';
import { readFocus } from '../server/selection.ts';
import { categories, createTask, ensureInbox, seedAreas, SUGGESTED_AREAS, type NewTask } from '../server/tasks.ts';
import { toInstant } from '../server/time.ts';

export const ZONE = 'Asia/Kolkata';
export const ist = (date: string, time: string) => toInstant(date, time, ZONE);

export interface World {
  ctx: Ctx; dir: string;
  at(date: string, time: string): void;
  cat(name: string): number;
  add(title: string, category: string, extra?: Partial<NewTask>): number;
  do(action: Action, options?: ActionOptions, taskId?: number, commandId?: string): ReturnType<typeof act>;
  current(): string | null;
  status(id: number): string;
  count(sql: string, ...args: any[]): number;
}

/** A fresh world at 10:00 IST on 29 December 2026, the date used throughout the requirements. */
export function world(file?: string): World {
  const dir = mkdtempSync(join(tmpdir(), 'focusqueue-'));
  let now = ist('2026-12-29', '10:00');
  const ctx = new Ctx(new Store(file ?? join(dir, 'live', 'focusqueue.db')), { clock: () => now, backupDir: join(dir, 'backups') });
  ensureInbox(ctx);
  seedAreas(ctx, SUGGESTED_AREAS);
  const w: World = {
    ctx, dir,
    at(date, time) { now = ist(date, time); },
    cat: (name) => categories(ctx).find((c) => c.name === name)!.id,
    add: (title, category, extra = {}) => createTask(ctx, { title, categoryId: w.cat(category), ...extra }),
    do: (action, options, taskId, commandId = randomUUID()) => act(ctx, { action, taskId, options, commandId, revision: readFocus(ctx).revision }),
    current: () => { reconcile(ctx); return viewFocus(ctx).current?.title ?? null; },
    status: (id) => ctx.db.get('SELECT status FROM task WHERE id = ?', id)!.status,
    count: (sql, ...args) => ctx.db.get<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...args)!.n,
  };
  return w;
}
