/** Areas, categories, tasks and dependencies: everything the queue is made of. */
import { AppError, Ctx, json, normalize, type Follow, type Priority } from './context.ts';
import type { Row } from './db.ts';

export const SUGGESTED_AREAS: { name: string; follow: Follow; categories: string[] }[] = [
  { name: 'Professional', follow: { mode: 'one', days: 3 }, categories: ['Architecture', 'Follow-ups'] },
  { name: 'Personal', follow: { mode: 'one', days: 1 }, categories: ['Yoga', 'Gym'] },
  {
    name: 'Interview preparation', follow: { mode: 'series', gaps: [1, 3, 7, 14] },
    categories: ['DSA', 'System design', 'Project deep dives', 'Languages'],
  },
];

/** Inbox always exists so capture can never fail for want of a category. */
export function ensureInbox(ctx: Ctx): number {
  const found = ctx.db.get<{ id: number }>("SELECT c.id FROM category c JOIN area a ON a.id = c.area_id WHERE a.name = 'Inbox' AND c.name = 'Inbox'");
  if (found) return found.id;
  const area = ctx.db.insert('area', { name: 'Inbox', position: -1 });
  return ctx.db.insert('category', { area_id: area, name: 'Inbox' });
}

export function seedAreas(ctx: Ctx, areas: { name: string; categories: string[] }[]): void {
  ctx.db.tx(() => {
    ensureInbox(ctx);
    areas.forEach((a, i) => {
      const suggested = SUGGESTED_AREAS.find((s) => s.name === a.name);
      const areaId = ctx.db.get<{ id: number }>('SELECT id FROM area WHERE name = ?', a.name)?.id
        ?? ctx.db.insert('area', { name: a.name, position: i, follow: suggested ? JSON.stringify(suggested.follow) : null });
      for (const name of a.categories) {
        if (!ctx.db.get('SELECT 1 FROM category WHERE area_id = ? AND name = ?', areaId, name)) {
          ctx.db.insert('category', { area_id: areaId, name });
        }
      }
    });
  });
}

export interface Category {
  id: number; name: string; areaId: number; area: string; path: string;
  priority: Priority | null; areaPriority: Priority | null;
  override: Priority | null; overrideExpiresAt: number | null;
  paused: boolean; archived: boolean; ownPaused: boolean; ownArchived: boolean;
  follow: Follow | null; areaFollow: Follow | null;
}

export function categories(ctx: Ctx): Category[] {
  return ctx.db.all(`SELECT c.*, a.name area, a.default_priority area_priority, a.paused area_paused,
      a.archived area_archived, a.follow area_follow
    FROM category c JOIN area a ON a.id = c.area_id ORDER BY a.position, a.id, c.id`)
    .map((r) => ({
      id: r.id, name: r.name, areaId: r.area_id, area: r.area, path: `${r.area}/${r.name}`,
      priority: r.default_priority, areaPriority: r.area_priority,
      override: r.override_priority, overrideExpiresAt: r.override_expires_at,
      paused: !!(r.paused || r.area_paused), archived: !!(r.archived || r.area_archived),
      ownPaused: !!r.paused, ownArchived: !!r.archived,
      follow: json<Follow | null>(r.follow, null), areaFollow: json<Follow | null>(r.area_follow, null),
    }));
}

/** Resolves "Area/Category" or an unambiguous category name. */
export function findCategory(ctx: Ctx, name: string): Category | undefined {
  const live = categories(ctx).filter((c) => !c.archived);
  const wanted = normalize(name.replace('/', ' '));
  const byPath = live.find((c) => normalize(`${c.area} ${c.name}`) === wanted);
  if (byPath) return byPath;
  const byName = live.filter((c) => normalize(c.name) === wanted);
  return byName.length === 1 ? byName[0] : undefined;
}

export function requireCategory(ctx: Ctx, id: number): Category {
  const c = categories(ctx).find((x) => x.id === id);
  if (!c) throw new AppError(404, 'category_not_found', 'Category not found');
  if (c.archived) throw new AppError(422, 'category_archived', `${c.path} is archived`);
  return c;
}

export function getTask(ctx: Ctx, id: number): Row {
  const t = ctx.db.get('SELECT * FROM task WHERE id = ?', id);
  if (!t) throw new AppError(404, 'task_not_found', 'Task not found');
  return t;
}

export interface NewTask {
  title: string; description?: string; doneWhen?: string; categoryId?: number; goalId?: number | null;
  kind?: 'task' | 'review' | 'followup'; batchAt?: number; position?: number; priority?: Priority | null;
  estimate?: number | null; availableAt?: number | null; dueAt?: number | null; softDue?: boolean;
  routineId?: number; scheduledDate?: string; scenarioId?: number; partIndex?: number; partTitle?: string; cardIndex?: number;
  planId?: number; round?: number; tags?: string[]; checklist?: string[]; relevance?: string | null; sourceUrl?: string | null;
  notes?: string; follow?: Follow | null; shelved?: boolean;
}

export function createTask(ctx: Ctx, t: NewTask): number {
  const title = t.title.trim();
  if (!title) throw new AppError(422, 'title_required', 'A task needs a title');
  if (t.availableAt && t.dueAt && t.dueAt < t.availableAt) {
    throw new AppError(422, 'due_before_available', 'The deadline is before the task becomes available');
  }
  const now = ctx.now();
  return ctx.db.insert('task', {
    title, description: t.description ?? '', done_when: t.doneWhen ?? '',
    category_id: t.categoryId ?? ensureInbox(ctx), goal_id: t.goalId ?? null, kind: t.kind ?? 'task',
    batch_at: t.batchAt ?? now, position: t.position ?? 0, priority: t.priority ?? null, estimate: t.estimate ?? null,
    available_at: t.availableAt ?? null, due_at: t.dueAt ?? null, soft_due: t.softDue ? 1 : 0,
    routine_id: t.routineId ?? null, scheduled_date: t.scheduledDate ?? null,
    scenario_id: t.scenarioId ?? null, part_index: t.partIndex ?? null, part_title: t.partTitle ?? null, card_index: t.cardIndex ?? null,
    plan_id: t.planId ?? null, round: t.round ?? null, tags: JSON.stringify(t.tags ?? []), checklist: JSON.stringify(t.checklist ?? ((t.kind ?? 'task') === 'task' && t.categoryId ? starterSteps(ctx, t.categoryId) : [])),
    relevance: t.relevance ?? null, source_url: t.sourceUrl ?? null, notes: t.notes ?? '',
    follow: t.follow ? JSON.stringify(t.follow) : null, created_at: now, shelved: t.shelved ? 1 : 0,
  });
}

/** The steps every new task in a category starts with, unless it brings its own. */
export const starterSteps = (ctx: Ctx, categoryId: number): string[] => ctx.getValue<string[]>(`starterSteps:${categoryId}`) ?? [];

/** The steps every new task of a routine starts with. */
export const routineSteps = (ctx: Ctx, id: number): string[] => ctx.getValue<string[]>(`routineSteps:${id}`)
  ?? json<string[]>(ctx.db.get('SELECT checklist FROM task WHERE routine_id = ? ORDER BY id DESC LIMIT 1', id)?.checklist, []);
export const setRoutineSteps = (ctx: Ctx, id: number, steps: string[]) => ctx.setValue(`routineSteps:${id}`, steps);

/** Adds an edge, or throws without writing if it would close a cycle. */
export function addDependency(ctx: Ctx, taskId: number, prereqId: number): void {
  if (taskId === prereqId) throw new AppError(422, 'dependency_cycle', 'A task cannot depend on itself');
  getTask(ctx, prereqId);
  const loops = ctx.db.get(`WITH RECURSIVE up(id) AS (
      SELECT ? UNION SELECT d.prereq_id FROM dependency d JOIN up ON d.task_id = up.id
    ) SELECT 1 hit FROM up WHERE id = ?`, prereqId, taskId);
  if (loops) throw new AppError(422, 'dependency_cycle', 'That prerequisite would create a circular dependency');
  ctx.db.run('INSERT OR IGNORE INTO dependency (task_id, prereq_id) VALUES (?, ?)', taskId, prereqId);
}

export function findDuplicate(ctx: Ctx, title: string, categoryId: number, dateOf: (t: Row) => boolean = () => true): Row | undefined {
  const wanted = normalize(title);
  return ctx.db.all("SELECT * FROM task WHERE status = 'open' AND category_id = ? AND kind = 'task'", categoryId)
    .find((t) => normalize(t.title) === wanted && dateOf(t));
}

export interface TaskPatch {
  title?: string; description?: string; doneWhen?: string; categoryId?: number; priority?: Priority | null; estimate?: number | null;
  availableAt?: number | null; dueAt?: number | null; blockReason?: string | null; notes?: string; artifact?: string;
  position?: number; prerequisites?: number[]; tags?: string[]; checklist?: string[];
}

export function patchTask(ctx: Ctx, id: number, revision: number, patch: TaskPatch): Row {
  return ctx.db.tx(() => {
    const t = getTask(ctx, id);
    if (t.revision !== revision) throw new AppError(409, 'stale_task', 'This task changed elsewhere. Reload and try again.', { task: viewTask(ctx, t) });
    const row: Row = {};
    if (patch.title !== undefined) {
      if (!patch.title.trim()) throw new AppError(422, 'title_required', 'A task needs a title');
      row.title = patch.title.trim();
    }
    if (patch.description !== undefined) row.description = patch.description;
    if (patch.doneWhen !== undefined) row.done_when = patch.doneWhen;
    if (patch.categoryId !== undefined) row.category_id = requireCategory(ctx, patch.categoryId).id;
    if (patch.priority !== undefined) row.priority = patch.priority;
    if (patch.estimate !== undefined) row.estimate = patch.estimate;
    if (patch.availableAt !== undefined) row.available_at = patch.availableAt;
    if (patch.dueAt !== undefined) {
      row.due_at = patch.dueAt;
      row.soft_due = 0;
    }
    if (patch.blockReason !== undefined) row.block_reason = patch.blockReason || null;
    if (patch.notes !== undefined) row.notes = patch.notes;
    if (patch.artifact !== undefined) row.artifact = patch.artifact;
    if (patch.position !== undefined) row.position = patch.position;
    if (patch.tags !== undefined) row.tags = JSON.stringify(patch.tags);
    if (patch.checklist !== undefined) {
      row.checklist = JSON.stringify(patch.checklist);
      if (t.routine_id) setRoutineSteps(ctx, t.routine_id, patch.checklist);
    }
    const due = patch.dueAt !== undefined ? patch.dueAt : t.due_at;
    const available = patch.availableAt !== undefined ? patch.availableAt : t.available_at;
    if (due && available && due < available) throw new AppError(422, 'due_before_available', 'The deadline is before the task becomes available');
    ctx.db.update('task', id, { ...row, revision: t.revision + 1 });
    if (patch.prerequisites) {
      ctx.db.run('DELETE FROM dependency WHERE task_id = ?', id);
      for (const p of patch.prerequisites) addDependency(ctx, id, p);
    }
    return viewTask(ctx, getTask(ctx, id));
  });
}

/** API shape of a task. */
export function viewTask(ctx: Ctx, t: Row, cats = categories(ctx)) {
  const c = cats.find((x) => x.id === t.category_id)!;
  return {
    id: t.id, title: t.title, description: t.description, doneWhen: t.done_when, kind: t.kind, status: t.status,
    categoryId: t.category_id, category: c.name, area: c.area, goalId: t.goal_id, scenarioId: t.scenario_id,
    partIndex: t.part_index, partTitle: t.part_title, cardIndex: t.card_index, priority: t.priority, estimate: t.estimate,
    availableAt: t.available_at, dueAt: t.due_at, softDue: !!t.soft_due, snoozeUntil: t.snooze_until, blockReason: t.block_reason,
    routineId: t.routine_id, scheduledDate: t.scheduled_date, planId: t.plan_id, round: t.round,
    tags: json<string[]>(t.tags, []), checklist: json<string[]>(t.checklist, []), relevance: t.relevance, sourceUrl: t.source_url,
    notes: t.notes, artifact: t.artifact, revision: t.revision, createdAt: t.created_at, closedAt: t.closed_at, shelved: !!t.shelved,
  };
}

const slug = (name: string) => {
  const s = name.trim();
  if (!s || s.includes('/')) throw new AppError(422, 'bad_name', 'Use a non-empty name without "/"');
  return s;
};

export function createCategory(ctx: Ctx, body: { name: string; areaId?: number; area?: string }): number {
  return ctx.db.tx(() => {
    let areaId = body.areaId;
    if (!areaId) {
      const area = slug(body.area ?? '');
      areaId = ctx.db.get<{ id: number }>('SELECT id FROM area WHERE name = ?', area)?.id ?? ctx.db.insert('area', { name: area, position: 99 });
    }
    const name = slug(body.name);
    if (ctx.db.get('SELECT 1 FROM category WHERE area_id = ? AND name = ?', areaId, name)) {
      throw new AppError(409, 'category_exists', `${name} already exists in this area`);
    }
    return ctx.db.insert('category', { area_id: areaId, name });
  });
}

/** Subcategories group the topics on a shelf. They never change what the queue offers. */
export interface Subcategories { names: string[]; of: Record<string, string> }
export const subcategories = (ctx: Ctx, categoryId: number): Subcategories => ctx.getValue<Subcategories>(`subcategories:${categoryId}`) ?? { names: [], of: {} };

/** Topics of a removed subcategory stay in the category. */
function setSubcategories(ctx: Ctx, categoryId: number, wanted: string[]): void {
  const names = wanted.map(slug);
  if (new Set(names.map(normalize)).size < names.length) throw new AppError(409, 'subcategory_exists', 'That subcategory already exists');
  const { of } = subcategories(ctx, categoryId);
  ctx.setValue(`subcategories:${categoryId}`, { names, of: Object.fromEntries(Object.entries(of).filter(([, name]) => names.includes(name))) });
}

export interface CategoryPatch {
  name?: string; areaId?: number; priority?: Priority | null; paused?: boolean; archived?: boolean;
  override?: { priority: Priority; expiresAt: number } | null; follow?: Follow | null;
  starterSteps?: string[]; subcategories?: string[];
  /** Archiving with open tasks: move them here, or pass 'pause' to keep them with the category. */
  openTasks?: number | 'pause';
}

export function patchCategory(ctx: Ctx, id: number, p: CategoryPatch): void {
  ctx.db.tx(() => {
    const c = categories(ctx).find((x) => x.id === id);
    if (!c) throw new AppError(404, 'category_not_found', 'Category not found');
    const row: Row = {};
    if (p.name !== undefined) row.name = slug(p.name);
    if (p.areaId !== undefined) row.area_id = p.areaId;
    if (p.priority !== undefined) row.default_priority = p.priority;
    if (p.paused !== undefined) row.paused = p.paused ? 1 : 0;
    if (p.follow !== undefined) row.follow = p.follow ? JSON.stringify(p.follow) : null;
    if (p.override !== undefined) {
      if (p.override && p.override.expiresAt <= ctx.now()) throw new AppError(422, 'override_expired', 'A temporary priority needs a future expiry');
      row.override_priority = p.override?.priority ?? null;
      row.override_expires_at = p.override?.expiresAt ?? null;
    }
    if (p.archived !== undefined) {
      if (c.path === 'Inbox/Inbox') throw new AppError(422, 'inbox_required', 'Inbox cannot be archived');
      if (p.archived) archiveTasks(ctx, [id], p.openTasks);
      row.archived = p.archived ? 1 : 0;
    }
    if (p.starterSteps !== undefined) ctx.setValue(`starterSteps:${id}`, p.starterSteps);
    if (p.subcategories !== undefined) setSubcategories(ctx, id, p.subcategories);
    if (Object.keys(row).length) ctx.db.update('category', id, row);
  });
}

function archiveTasks(ctx: Ctx, ids: number[], choice: number | 'pause' | undefined): void {
  const open = ids.flatMap((id) => ctx.db.all("SELECT id FROM task WHERE status = 'open' AND category_id = ?", id));
  if (!open.length) return;
  if (choice === undefined) {
    throw new AppError(409, 'open_tasks', `${open.length} open task(s) here. Move them or pause them with the category.`, { count: open.length });
  }
  if (choice === 'pause') return;
  if (ids.includes(choice)) throw new AppError(422, 'bad_target', 'Choose a different category to move tasks to');
  requireCategory(ctx, choice);
  for (const t of open) ctx.db.run('UPDATE task SET category_id = ?, revision = revision + 1 WHERE id = ?', choice, t.id);
}

export function patchArea(ctx: Ctx, id: number, p: Omit<CategoryPatch, 'areaId' | 'override' | 'starterSteps' | 'subcategories'>): void {
  ctx.db.tx(() => {
    const area = ctx.db.get('SELECT * FROM area WHERE id = ?', id);
    if (!area) throw new AppError(404, 'area_not_found', 'Area not found');
    const row: Row = {};
    if (p.name !== undefined) row.name = slug(p.name);
    if (p.priority !== undefined) row.default_priority = p.priority;
    if (p.paused !== undefined) row.paused = p.paused ? 1 : 0;
    if (p.follow !== undefined) row.follow = p.follow ? JSON.stringify(p.follow) : null;
    if (p.archived !== undefined) {
      if (area.name === 'Inbox') throw new AppError(422, 'inbox_required', 'Inbox cannot be archived');
      if (p.archived) archiveTasks(ctx, ctx.db.all('SELECT id FROM category WHERE area_id = ?', id).map((r) => r.id), p.openTasks);
      row.archived = p.archived ? 1 : 0;
    }
    ctx.db.update('area', id, row);
  });
}
