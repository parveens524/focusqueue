import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { Ctx } from '../server/context.ts';
import { Store } from '../server/db.ts';
import { act, reconcile, undoAdd, viewFocus, viewQueue } from '../server/focus.ts';
import { toCsv, toMarkdown, range, viewDay } from '../server/history.ts';
import { rank, readFocus } from '../server/selection.ts';
import { addDependency, patchCategory, patchTask } from '../server/tasks.ts';
import { capture } from '../server/capture.ts';
import { heartbeat } from '../server/focus.ts';
import { ist, world, type World } from './helpers.ts';

/** The six rows from "Worked queue at 10 a.m. IST". */
function worked(w: World) {
  patchCategory(w.ctx, w.cat('System design'), { priority: 'high' });
  patchCategory(w.ctx, w.cat('Project deep dives'), { priority: 'high' });
  const review = w.add('Submit logging review', 'Architecture', { dueAt: ist('2026-12-29', '10:40') });
  const design = w.add('Practice booking design', 'System design');
  const heap = w.add('Implement heap insertion', 'DSA');
  const story = w.add('Rehearse project story', 'Project deep dives', { priority: 'low' });
  const gym = w.add('Gym', 'Gym', { priority: 'urgent', availableAt: ist('2026-12-29', '18:00') });
  const retries = w.add('Explain retries', 'System design');
  addDependency(w.ctx, retries, design);
  return { review, design, heap, story, gym, retries };
}

test('T02 worked queue: order, exclusions and reasons', () => {
  const w = world();
  worked(w);
  const r = rank(w.ctx);
  assert.deepEqual(r.eligible.map((x) => x.task.title), ['Submit logging review', 'Practice booking design', 'Implement heap insertion', 'Rehearse project story']);
  assert.equal(r.eligible[0]!.reason, 'Due in 40 minutes.');
  assert.match(r.eligible[1]!.reason, /High priority, inherited from System design/);
  assert.equal(r.excluded.find((x) => x.task.title === 'Gym')!.group, 'waiting');
  assert.equal(r.excluded.find((x) => x.task.title === 'Explain retries')!.reason, 'Needs “Practice booking design” first');
});

test('worked queue continues: finishing unlocks the dependent, a pin overrides it', () => {
  const w = world();
  const t = worked(w);
  assert.equal(w.current(), 'Submit logging review');
  w.at('2026-12-29', '10:15');
  w.do('done');
  assert.equal(w.current(), 'Practice booking design');
  w.do('pin', {}, t.heap);
  w.do('done');
  assert.equal(w.current(), 'Implement heap insertion');
  w.do('done');
  assert.equal(w.current(), 'Explain retries');
});

test('T03 raising a category never replaces the running card', () => {
  const w = world();
  w.add('Design a cache', 'System design');
  assert.equal(w.current(), 'Design a cache');
  w.do('start');
  w.add('Read a memo', 'Architecture', { priority: 'high' });
  w.add('Implement a trie', 'DSA');
  patchCategory(w.ctx, w.cat('DSA'), { priority: 'urgent' });
  assert.equal(w.current(), 'Design a cache');
  assert.equal(viewFocus(w.ctx).next!.title, 'Implement a trie');
});

test('T04 two tabs completing at once record one completion', () => {
  const w = world();
  const a = w.add('A', 'Gym');
  w.add('B', 'Gym');
  w.add('C', 'Gym');
  reconcile(w.ctx);
  const revision = readFocus(w.ctx).revision;
  const cmd = { action: 'done' as const, taskId: a, revision };
  act(w.ctx, { ...cmd, commandId: 'tab-one-1' });
  assert.throws(() => act(w.ctx, { ...cmd, commandId: 'tab-two-1' }), /changed in another window/);
  assert.equal(w.current(), 'B');
  assert.equal(w.count("event WHERE action = 'done'"), 1);
  // A network retry of the first command returns its stored outcome.
  act(w.ctx, { ...cmd, commandId: 'tab-one-1' });
  assert.equal(w.count("event WHERE action = 'done'"), 1);
});

test('T05 snoozing the only task waits, then brings it back', () => {
  const w = world();
  w.add('Stretch', 'Yoga');
  w.current();
  w.do('later', { preset: '15m' });
  const f = viewFocus(w.ctx);
  assert.equal(f.state, 'waiting');
  assert.equal(f.nextRelease!.at, ist('2026-12-29', '10:15'));
  assert.equal(w.current(), null);
  w.at('2026-12-29', '10:15');
  assert.equal(w.current(), 'Stretch');
});

test('T06a circular and self dependencies are rejected without a trace', () => {
  const w = world();
  const [a, b, c] = ['A', 'B', 'C'].map((t) => w.add(t, 'DSA')) as [number, number, number];
  addDependency(w.ctx, b, a);
  addDependency(w.ctx, c, b);
  assert.throws(() => patchTask(w.ctx, a, 1, { title: 'Changed', prerequisites: [c] }), /circular/);
  assert.equal(w.ctx.db.get('SELECT title FROM task WHERE id = ?', a)!.title, 'A');
  assert.throws(() => addDependency(w.ctx, a, a), /itself/);
  assert.equal(w.count('dependency'), 2);
});

test('T08 a session across midnight splits minutes and counts one completion', () => {
  const w = world();
  w.at('2026-12-29', '23:55');
  w.add('Late reading', 'Languages');
  w.current();
  w.do('start');
  w.at('2026-12-30', '00:05');
  w.do('done');
  const first = viewDay(w.ctx, '2026-12-29').totals;
  const second = viewDay(w.ctx, '2026-12-30').totals;
  assert.deepEqual([first.trackedMinutes, first.completed], [5, 0]);
  assert.deepEqual([second.trackedMinutes, second.completed], [5, 1]);
});

test('T09 undoing yesterday leaves current work alone; recompletion counts once', () => {
  const w = world();
  const a = w.add('Write notes', 'Gym');
  w.current();
  w.do('done');
  w.at('2026-12-30', '09:00');
  w.add('Other work', 'Gym', { dueAt: ist('2026-12-30', '10:30') });
  assert.equal(w.current(), 'Other work');
  w.do('reopen', {}, a);
  assert.equal(viewDay(w.ctx, '2026-12-29').totals.completed, 0);
  assert.equal(w.current(), 'Other work');
  w.do('later', { preset: '1h' });
  assert.equal(w.current(), 'Write notes', 'its suspended follow-up must not appear');
  w.do('done');
  assert.equal(viewDay(w.ctx, '2026-12-29').totals.completed, 0);
  assert.equal(viewDay(w.ctx, '2026-12-30').totals.completed, 1);
  assert.equal(w.count("event WHERE task_id = ? AND action = 'reopened'", a), 1, 'the audit event stays');
});

test('T11 End day survives a restart until Resume', () => {
  const w = world();
  w.add('Low', 'Gym', { priority: 'low' });
  w.add('High', 'Gym', { priority: 'high' });
  assert.equal(w.current(), 'High');
  w.do('end_day');
  const file = w.ctx.db.file;
  w.ctx.db.close();
  const again = new Ctx(new Store(file), { clock: () => ist('2026-12-30', '08:00') });
  reconcile(again);
  assert.equal(viewFocus(again).state, 'suspended');
  assert.equal(viewFocus(again).current, null);
  act(again, { action: 'resume', revision: readFocus(again).revision });
  assert.equal(viewFocus(again).current!.title, 'High');
});

test('T13 an empty scope explains itself and warns about hidden deadlines', () => {
  const w = world();
  w.do('scope', { scope: { categoryId: w.cat('DSA') } });
  w.add('File the report', 'Architecture', { priority: 'urgent', dueAt: ist('2026-12-29', '11:00') });
  assert.equal(w.current(), null);
  const f = viewFocus(w.ctx);
  assert.equal(f.state, 'filtered');
  assert.equal(f.scope.name, 'Interview preparation/DSA');
  assert.equal(f.hiddenDeadlines[0]!.title, 'File the report');
});

test('T14 skipping the only task does not loop; two tasks alternate', () => {
  const w = world();
  w.add('Only', 'Gym');
  w.current();
  w.do('skip');
  assert.equal(w.current(), null);
  assert.equal(viewFocus(w.ctx).state, 'skipped');
  w.do('resume');
  assert.equal(w.current(), 'Only');
  w.add('Second', 'Gym');
  w.do('skip');
  assert.equal(w.current(), 'Second');
  w.do('done');
  assert.equal(w.current(), 'Only');
});

test('a scope that hides the current card asks first', () => {
  const w = world();
  w.add('Yoga flow', 'Yoga');
  w.add('Heap', 'DSA');
  assert.equal(w.current(), 'Yoga flow');
  const scope = { categoryId: w.cat('DSA') };
  assert.throws(() => w.do('scope', { scope }), /outside that scope/);
  w.do('scope', { scope, current: 'keep' });
  assert.equal(w.current(), 'Yoga flow');
  w.do('done');
  assert.equal(w.current(), 'Heap');
});

test('blocking, unblocking and a canceled prerequisite', () => {
  const w = world();
  const a = w.add('A', 'Gym');
  const b = w.add('B', 'Gym');
  addDependency(w.ctx, b, a);
  w.current();
  assert.throws(() => w.do('blocked', {}), /reason/);
  w.do('blocked', { reason: 'Waiting for a key' });
  assert.equal(viewFocus(w.ctx).state, 'blocked');
  w.do('unblock', {}, a);
  assert.equal(w.current(), 'A');
  w.do('cancel', {}, a);
  assert.equal(w.current(), null);
  assert.match(viewQueue(w.ctx).excluded[0]!.reason, /was canceled\. Remove or replace it/);
});

test('a time limit hides unestimated and long work until asked', () => {
  const w = world();
  w.add('Unknown', 'Gym', { priority: 'urgent' });
  w.add('Long', 'Gym', { estimate: 60 });
  w.add('Short', 'Gym', { estimate: 10 });
  w.do('scope', { maxMinutes: 15 });
  assert.equal(w.current(), 'Short');
  assert.deepEqual(rank(w.ctx).excluded.map((e) => e.group).sort(), ['filtered', 'unestimated']);
  w.do('scope', { showUnestimated: true });
  assert.equal(viewFocus(w.ctx).next!.title, 'Unknown');
});

test('an interrupted timer asks, and uncounted time stays out', () => {
  const w = world();
  w.add('Deep work', 'Gym');
  w.current();
  w.do('start');
  w.at('2026-12-29', '10:05');
  heartbeat(w.ctx);
  w.at('2026-12-29', '10:10');
  heartbeat(w.ctx);
  w.at('2026-12-29', '13:00');
  heartbeat(w.ctx);
  assert.ok(viewFocus(w.ctx).current!.interruption);
  w.do('resolve_gap', { count: false });
  w.at('2026-12-29', '13:05');
  w.do('done');
  assert.equal(viewDay(w.ctx, '2026-12-29').totals.trackedMinutes, 15);
});

test('an interruption nobody answered is not counted as work', () => {
  const w = world();
  w.add('Deep work', 'Gym');
  w.current();
  w.do('start');
  w.at('2026-12-29', '10:05');
  heartbeat(w.ctx);
  w.at('2026-12-29', '10:10');
  heartbeat(w.ctx);
  w.at('2026-12-29', '13:00');
  heartbeat(w.ctx);
  w.do('done');
  assert.equal(viewDay(w.ctx, '2026-12-29').totals.trackedMinutes, 10);
});

test('undoing an addition removes only untouched tasks', () => {
  const w = world();
  const a = w.add('A', 'Gym');
  const b = w.add('B', 'Gym');
  w.current();
  w.do('start');
  assert.deepEqual(undoAdd(w.ctx, [a, b]), { removed: 1, kept: 1 });
  assert.equal(w.current(), 'A');
});

test('exports escape table and formula characters; untimed work says so', () => {
  const w = world();
  w.add('=HYPERLINK("x") | a', 'Gym');
  w.current();
  w.do('done');
  const days = range(w.ctx, '2026-12-29', '2026-12-29');
  assert.match(toMarkdown(days), /\\\| a \| Personal\/Gym \| Untracked/);
  assert.match(toCsv(days), /"'=HYPERLINK\(""x""\) \| a"/);
});

test('files are private to the user', async () => {
  const w = world();
  const { statSync } = await import('node:fs');
  assert.equal(statSync(w.ctx.db.file).mode & 0o777, 0o600);
  assert.equal(statSync(join(w.dir, 'live')).mode & 0o777, 0o700);
});

test('Done to next card stays under 250 ms at p95 with 10,000 tasks', () => {
  const w = world();
  w.ctx.db.tx(() => { for (let i = 0; i < 10_000; i++) w.add(`Task ${i}`, 'Gym', { estimate: 15, position: i }); });
  w.current();
  const times: number[] = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    w.do('done');
    viewFocus(w.ctx);
    times.push(performance.now() - start);
  }
  const p95 = times.sort((a, b) => a - b)[28]!;
  console.log(`p95 ${p95.toFixed(0)} ms`);
  assert.ok(p95 < 250, `p95 was ${p95.toFixed(0)} ms`);
});

test('capture: availability, deadline, duration, category, duplicates and retries', () => {
  const w = world();
  const go = (text: string, requestId: string = crypto.randomUUID(), extra = {}) => capture(w.ctx, { text, requestId, ...extra });
  const gym = go('Gym tomorrow at 6 pm for 45 minutes', 'request-gym');
  assert.ok(gym.kind === 'task');
  assert.deepEqual([gym.task.title, gym.task.category, gym.task.estimate, gym.task.availableAt, gym.task.dueAt], ['Gym', 'Gym', 45, ist('2026-12-30', '18:00'), null]);
  const again = go('Gym tomorrow at 6 pm for 45 minutes', 'request-gym');
  assert.ok(again.kind === 'task' && again.task.id === gym.task.id);
  assert.equal(go('Gym tomorrow at 6 pm').kind, 'duplicate');
  const due = go('Finish the logging review by noon, urgent.');
  assert.ok(due.kind === 'task');
  assert.deepEqual([due.task.title, due.task.dueAt, due.task.priority, due.task.category], ['Finish the logging review', ist('2026-12-29', '12:00'), 'urgent', 'Inbox']);
  const plain = go('Buy a desk lamp');
  assert.ok(plain.kind === 'task');
  assert.deepEqual([plain.task.dueAt, plain.task.priority, plain.task.estimate, plain.task.category], [null, null, null, 'Inbox']);
  const friday = go('Send the slides by Friday');
  assert.ok(friday.kind === 'task');
  assert.equal(friday.task.dueAt, ist('2027-01-02', '00:00') - 1000);
  assert.equal(go('Call home by 9 am').kind, 'confirm', 'a deadline in the past is a question');
  assert.equal(go('Call home at 6').kind, 'confirm', 'no am or pm is a question');
  assert.equal(go('Yoga every day at 7 am').kind, 'routine');
  assert.equal(go('I have 90 minutes today. Prepare me for a backend interview.').kind, 'planning');
  assert.equal(go('Make DSA my top category this week').kind, 'command');
  assert.equal(go('Only show interview tasks').kind, 'command');
});

test('urgent capture queues next without replacing the open card', () => {
  const w = world();
  w.add('Draw the last-room booking flow', 'System design');
  w.current();
  const r = capture(w.ctx, { text: 'Finish the logging review by noon, urgent.', requestId: 'capture-urgent' });
  assert.ok(r.kind === 'task' && r.queuedNext);
  const f = viewFocus(w.ctx);
  assert.equal(f.current!.title, 'Draw the last-room booking flow');
  assert.equal(f.urgent!.title, 'Finish the logging review');
});
