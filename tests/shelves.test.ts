import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { capture } from '../server/capture.ts';
import { defineTarget, reconcileDaily, viewDaily } from '../server/daily.ts';
import { restore } from '../server/backup.ts';
import { Store } from '../server/db.ts';
import { focusSelection, moveTasks, undoAdd, viewFocus, viewQueue } from '../server/focus.ts';
import { acceptPlan, catalogPlan, getCapture, saveDraft } from '../server/plans.ts';
import { readFocus } from '../server/selection.ts';
import { addTopics, fileTopics, viewShelves } from '../server/shelves.ts';
import { addDependency, patchCategory } from '../server/tasks.ts';
import { ist, world, type World } from './helpers.ts';

const move = (w: World, to: 'queue' | 'category', ...taskIds: number[]) => moveTasks(w.ctx, { taskIds, to, commandId: randomUUID() });
const shelf = (w: World, name = 'System design') => viewShelves(w.ctx).find((s) => s.name === name)!;
const list = (n: number) => Array.from({ length: n }, (_, i) => `Topic ${i + 1}`).join('\n');

test('20 topics wait in a category, 10 are pulled, and some go back', () => {
  const w = world();
  const { taskIds } = addTopics(w.ctx, w.cat('System design'), list(20));
  assert.equal(w.current(), null, 'a shelved topic is never offered');
  assert.equal(viewFocus(w.ctx).counts.shelved, 20);
  assert.equal(shelf(w).kept.length, 20);

  assert.equal(move(w, 'queue', ...taskIds.slice(0, 10)).topics, 10);
  assert.equal(w.current(), 'Topic 1');
  assert.deepEqual([shelf(w).kept.length, shelf(w).queued.length], [10, 10]);
  assert.equal(viewQueue(w.ctx).eligible.length, 9, 'the tenth is the current card');

  move(w, 'category', ...taskIds.slice(0, 3));
  assert.equal(w.current(), 'Topic 4', 'putting back the current card brings up the next');
  assert.deepEqual([shelf(w).kept.length, shelf(w).queued.length], [13, 7]);
  assert.equal(shelf(w).kept[0]!.title, 'Topic 1', 'and it returns to its old position');
});

test('adding topics strips list markers, skips repeats and is safe to retry', () => {
  const w = world();
  const id = randomUUID();
  const text = '1. URL shortener\n- Rate limiter\n\n  * 3D maps\nrate limiter\n2 phase commit';
  const first = addTopics(w.ctx, w.cat('System design'), text, id);
  assert.deepEqual(shelf(w).kept.map((t) => t.title), ['URL shortener', 'Rate limiter', '3D maps', '2 phase commit']);
  assert.deepEqual(first.skipped, ['rate limiter']);
  assert.deepEqual(addTopics(w.ctx, w.cat('System design'), text, id), first);
  assert.throws(() => addTopics(w.ctx, w.cat('DSA'), list(101)), /up to 100/);
  assert.equal(shelf(w, 'DSA').kept.length, 0);
});

test('a planned exercise moves as one topic, and a pull brings what it needs', () => {
  const w = world();
  const r = capture(w.ctx, { text: 'Give me 2 systems to design', requestId: randomUUID(), as: 'planning' });
  const draft = saveDraft(w.ctx, r.captureId, catalogPlan(w.ctx, getCapture(w.ctx, r.captureId)), 'catalog');
  const receipt = acceptPlan(w.ctx, r.captureId, { keys: draft.items.map((i) => i.key), mode: 'category', commandId: randomUUID() });
  assert.equal(w.current(), null);
  const [a, b] = shelf(w).kept;
  assert.ok(a!.cards > 1 && a!.cards + b!.cards === receipt.cards);

  assert.equal(move(w, 'queue', a!.taskIds.at(-1)!).taskIds.length, a!.cards);
  assert.deepEqual([shelf(w).kept.length, shelf(w).queued.length], [1, 1]);

  const extra = w.add('Compare both designs', 'System design', { shelved: true });
  addDependency(w.ctx, extra, b!.taskIds.at(-1)!);
  assert.deepEqual(move(w, 'queue', extra).needed.length, b!.cards);
  assert.equal(shelf(w).kept.length, 0);
});

test('putting back keeps progress, stops the timer, and clears pins and selections', () => {
  const w = world();
  const [a, b] = [w.add('First', 'DSA', { notes: 'half done' }), w.add('Second', 'DSA')];
  w.current();
  w.do('start');
  w.at('2026-12-29', '10:20');
  w.do('pin', {}, b);
  move(w, 'category', a, b);
  assert.equal(w.current(), null);
  assert.equal(w.count('session WHERE end_at IS NULL'), 0);
  assert.equal(readFocus(w.ctx).pin_id, null);
  assert.throws(() => move(w, 'category', a), /already in its category/);
  move(w, 'queue', a);
  const c = viewFocus(w.ctx).current!;
  assert.deepEqual([c.title, c.notes, c.trackedMs], ['First', 'half done', 20 * 60_000]);

  focusSelection(w.ctx, { taskIds: [a, b], revision: readFocus(w.ctx).revision });
  assert.equal(shelf(w, 'DSA').kept.length, 0, 'selecting a shelved topic pulls it');
  move(w, 'category', a, b);
  assert.equal(readFocus(w.ctx).selection, null);
});

test('reviews and routines stay where they are, and a near deadline is still shown', () => {
  const w = world();
  const design = w.add('Draw the booking flow', 'System design');
  w.current(); w.do('start'); w.do('done');
  const review = w.ctx.db.get("SELECT id FROM task WHERE kind = 'review'")!.id;
  assert.throws(() => move(w, 'category', review), /follow their own schedule/);
  assert.throws(() => move(w, 'category', design), /Only open tasks/);
  const due = w.add('Send the form', 'Gym', { dueAt: ist('2026-12-29', '11:00'), shelved: true });
  assert.deepEqual(viewFocus(w.ctx).hiddenDeadlines.map((d) => [d.id, d.shelved]), [[due, true]]);
});

test('a daily task that was put back returns the next day', () => {
  const w = world();
  w.ctx.saveSettings({ daily: w.ctx.settings.daily.map((t) => ({ ...t, enabled: t.id === 'rds' })) });
  defineTarget(w.ctx, 'rds', { definition: 'review one database topic' });
  const slot = () => { reconcileDaily(w.ctx); return viewDaily(w.ctx).slots[0]!; };
  const id = slot().taskId!;
  move(w, 'category', id);
  assert.deepEqual([slot().status, w.current()], ['deferred', null]);
  w.at('2026-12-30', '08:00');
  assert.deepEqual([slot().status, slot().taskId], ['planned', id]);
  assert.match(w.current()!, /RDS/);
});

test('a version 1 database is backed up, upgraded and keeps its tasks in the queue', () => {
  const w = world();
  w.add('Old task', 'DSA');
  w.ctx.db.exec('ALTER TABLE task DROP COLUMN shelved; PRAGMA user_version = 1');
  w.ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const file = join(w.dir, 'old.db');
  copyFileSync(w.ctx.db.file, file);
  const backups = join(w.dir, 'upgrade-backups');
  const up = new Store(file, backups);
  assert.equal(up.version(), 2);
  assert.equal(up.get("SELECT shelved FROM task WHERE title = 'Old task'")!.shelved, 0);
  up.close();
  new Store(file, backups).close();
  const copies = readdirSync(backups);
  assert.equal(copies.length, 1, 'one copy, made only when upgrading');
  const copy = new DatabaseSync(join(backups, copies[0]!), { readOnly: true });
  assert.equal((copy.prepare('PRAGMA user_version').get() as any).user_version, 1);
  copy.close();

  const live = world();
  mkdirSync(live.ctx.backupDir!, { recursive: true });
  restore(live.ctx, file.replace('old.db', 'upgrade-backups/') + copies[0]);
  assert.equal(live.ctx.db.version(), 2, 'an old backup is upgraded when it is restored');
  assert.equal(live.current(), 'Old task');
});

test('topics can be filed under subcategories, and removing one keeps its topics', () => {
  const w = world();
  const id = w.cat('System design');
  patchCategory(w.ctx, id, { subcategories: ['Building blocks', 'Product designs'] });
  const { taskIds } = addTopics(w.ctx, id, 'Kafka\nRedis', undefined, 'Building blocks');
  addTopics(w.ctx, id, 'Design Uber');
  const subs = () => Object.fromEntries(shelf(w).topics.map((t) => [t.title, t.sub]));
  assert.deepEqual(subs(), { Kafka: 'Building blocks', Redis: 'Building blocks', 'Design Uber': null });

  const order = () => shelf(w).topics.map((t) => t.title);
  const before = order();
  move(w, 'queue', taskIds[0]!);
  assert.deepEqual(order(), before, 'queueing does not reorder the shelf');
  assert.equal(subs().Kafka, 'Building blocks');
  fileTopics(w.ctx, id, [`t${taskIds[1]}`], 'Product designs');
  assert.equal(subs().Redis, 'Product designs');
  assert.throws(() => fileTopics(w.ctx, id, [`t${taskIds[1]}`], 'Nope'), /not found/);
  assert.throws(() => patchCategory(w.ctx, id, { subcategories: ['A', 'a'] }), /already exists/);

  patchCategory(w.ctx, id, { subcategories: ['Product designs'] });
  assert.deepEqual(subs(), { Kafka: null, Redis: 'Product designs', 'Design Uber': null });
});

test('undoing an added topic does not file the next task under its subcategory', () => {
  const w = world();
  const id = w.cat('DSA');
  patchCategory(w.ctx, id, { subcategories: ['Heaps'] });
  const { taskIds } = addTopics(w.ctx, id, 'Heap sort', undefined, 'Heaps');
  undoAdd(w.ctx, taskIds);
  const next = w.add('Binary search', 'DSA');
  assert.equal(next, taskIds[0], 'the ID is used again');
  assert.equal(shelf(w, 'DSA').topics[0]!.sub, null);
});
