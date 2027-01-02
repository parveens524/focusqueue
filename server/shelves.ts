/** Categories as shelves: topics wait there until they are pulled into the queue, and can be put back. */
import { AppError, Ctx } from './context.ts';
import type { Row } from './db.ts';
import { rank, readFocus } from './selection.ts';
import { categories, createTask, findDuplicate, requireCategory, subcategories } from './tasks.ts';

/** Cards of one exercise are one topic. Any other task is a topic of its own. */
export const topicKey = (t: Row): string => (t.scenario_id !== null && t.kind === 'task' ? `s${t.scenario_id}` : `t${t.id}`);

/** Reviews and follow-ups have due dates of their own, and a routine belongs to its day. */
const movable = (t: Row) => t.status === 'open' && t.kind === 'task' && t.routine_id === null;

/** Everything that has to move with these tasks, leaving out what is already there. */
export function moveSet(ctx: Ctx, asked: Row[], to: 'queue' | 'category'): { rows: Row[]; needed: string[] } {
  const found = new Map<number, Row>();
  const topics = new Set(asked.map(topicKey));
  const needed = new Set<string>();
  const stack = asked.filter(movable);
  while (stack.length) {
    const t = stack.pop()!;
    if (found.has(t.id)) continue;
    found.set(t.id, t);
    if (t.scenario_id !== null) stack.push(...ctx.db.all("SELECT * FROM task WHERE scenario_id = ? AND kind = 'task' AND status = 'open'", t.scenario_id));
    if (to === 'category') continue;
    for (const p of ctx.db.all("SELECT t.* FROM dependency d JOIN task t ON t.id = d.prereq_id WHERE d.task_id = ? AND t.status = 'open' AND t.shelved = 1", t.id)) {
      if (!topics.has(topicKey(p))) needed.add(p.title);
      stack.push(p);
    }
  }
  return { rows: [...found.values()].filter((t) => !!t.shelved === (to === 'queue')), needed: [...needed] };
}

export function place(ctx: Ctx, rows: Row[], to: 'queue' | 'category'): void {
  for (const t of rows) {
    ctx.db.run('UPDATE task SET shelved = ?, revision = revision + 1 WHERE id = ?', to === 'category' ? 1 : 0, t.id);
    ctx.event(t.id, to === 'category' ? 'put_back' : 'pulled');
  }
}

const MAX_TOPICS = 100;

/** One topic per line, kept exactly as written apart from list markers. */
export function addTopics(ctx: Ctx, categoryId: number, text: string, commandId?: string, sub: string | null = null): { taskIds: number[]; skipped: string[] } {
  return ctx.command(commandId, 'topics:add', () => {
    requireCategory(ctx, categoryId);
    const titles = text.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '').trim()).filter(Boolean);
    if (!titles.length) throw new AppError(422, 'empty', 'Type at least one topic');
    if (titles.length > MAX_TOPICS) throw new AppError(422, 'too_many_topics', `Add up to ${MAX_TOPICS} topics at a time`);
    const long = titles.find((t) => t.length > 300);
    if (long) throw new AppError(422, 'title_too_long', `“${long.slice(0, 40)}…” is over 300 characters`);
    const taskIds: number[] = [];
    const skipped: string[] = [];
    titles.forEach((title, position) => {
      if (findDuplicate(ctx, title, categoryId)) skipped.push(title);
      else taskIds.push(createTask(ctx, { title, categoryId, position, shelved: true }));
    });
    fileTopics(ctx, categoryId, taskIds.map((id) => `t${id}`), sub);
    return { taskIds, skipped };
  });
}

/** Files topics under a subcategory, or back under none. */
export function fileTopics(ctx: Ctx, categoryId: number, keys: string[], sub: string | null): void {
  ctx.db.tx(() => {
    const { names, of } = subcategories(ctx, categoryId);
    if (sub !== null && !names.includes(sub)) throw new AppError(404, 'subcategory_not_found', 'Subcategory not found');
    if (!names.length) return;
    // Deleted rows can give their ID to a later task, so entries without a topic are dropped.
    const live = new Set(ctx.db.all("SELECT * FROM task WHERE category_id = ? AND kind = 'task'", categoryId).map(topicKey));
    const next = Object.fromEntries(Object.entries(of).filter(([key]) => live.has(key) && !keys.includes(key)));
    if (sub !== null) for (const key of keys) if (live.has(key)) next[key] = sub;
    ctx.setValue(`subcategories:${categoryId}`, { names, of: next });
  });
}

export interface Topic {
  key: string; title: string; taskIds: number[]; place: 'category' | 'queue' | 'done';
  cards: number; done: number; minutes: number; dueAt: number | null; fixed: boolean; state: string | null; sub: string | null;
  /** A blog post, which the category lists by itself. */
  post: boolean;
}

/** Every live category with its topics, wherever they are kept. */
export function viewShelves(ctx: Ctx) {
  const f = readFocus(ctx);
  const { daily, reading } = ctx.settings;
  const home = daily.find((t) => t.kind === 'reading')?.categoryId;
  const why = new Map(rank(ctx, f).excluded.map((e) => [e.task.id as number, e.reason]));
  const rows = ctx.db.all(`SELECT t.*, s.title scenario, EXISTS (SELECT 1 FROM article a WHERE a.url = t.source_url) post FROM task t LEFT JOIN scenario s ON s.id = t.scenario_id
    WHERE t.kind = 'task' AND (t.status = 'open' OR (t.status = 'done' AND t.routine_id IS NULL))
    ORDER BY t.batch_at, t.position, t.id`);
  const byCategory = Map.groupBy(rows, (t) => t.category_id as number);
  return categories(ctx).filter((c) => !c.archived).map((c) => {
    const { names, of } = subcategories(ctx, c.id);
    const topics = [...Map.groupBy(byCategory.get(c.id) ?? [], topicKey)].map(([key, cards]): Topic => {
      const open = cards.filter((t) => t.status === 'open');
      const queued = open.filter((t) => !t.shelved);
      const working = queued.some((t) => t.id === f.current_id);
      const ready = working || queued.some((t) => !why.has(t.id));
      return {
        key, title: cards[0]!.scenario ?? cards[0]!.title, taskIds: open.map((t) => t.id),
        place: !open.length ? 'done' : queued.length ? 'queue' : 'category',
        cards: cards.length, done: cards.length - open.length, minutes: open.reduce((n, t) => n + (t.estimate ?? 0), 0),
        dueAt: open.reduce<number | null>((d, t) => (t.due_at && (!d || t.due_at < d) ? t.due_at : d), null),
        fixed: open.some((t) => t.routine_id !== null),
        sub: of[key] ?? null, post: c.id === home && !!cards[0]!.post,
        state: working ? 'On your focus card' : !queued.length || ready ? null : why.get(queued[0]!.id)!,
      };
    });
    const at = (p: Topic['place']) => topics.filter((t) => t.place === p);
    /** The blogs that are on, for the category their posts are kept in. */
    const blogs = c.id === home ? reading.sources.filter((s) => s.enabled).map((s) => s.name) : null;
    return { blogs, id: c.id, name: c.name, area: c.area, paused: c.paused, subcategories: names, topics: topics.filter((t) => t.place !== 'done'), kept: at('category'), queued: at('queue'), done: at('done').reverse().slice(0, 50), doneCount: at('done').length };
  });
}
