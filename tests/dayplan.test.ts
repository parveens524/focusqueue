import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { capture } from '../server/capture.ts';
import { viewDayPlan } from '../server/dayplan.ts';
import { suggest, toggle } from '../server/fit.ts';
import { addToDay, skipDay, startDay, viewFocus, viewQueue } from '../server/focus.ts';
import { addDependency } from '../server/tasks.ts';
import { ist, world, type World } from './helpers.ts';

const D = '2026-12-29';
const start = (w: World, ids: number[], current?: 'keep' | 'switch') => startDay(w.ctx, { taskIds: ids, minutes: 60, current, commandId: randomUUID() });
const add = (w: World, text: string) => capture(w.ctx, { text, requestId: randomUUID(), as: 'task' }) as any;
const offered = (w: World) => viewFocus(w.ctx).day.offer;

test('suggestions put today’s deadlines first and never exceed the time', () => {
  const t = (id: number, estimate: number | null, extra = {}) => ({ id, estimate, dueToday: false, needs: [], ...extra });
  const list = [t(1, 45), t(2, 30, { needs: [1] }), t(3, 30, { dueToday: true }), t(4, null), t(5, 15)];
  assert.deepEqual(suggest(list, 60), [3, 4], 'an unestimated task counts as 25 minutes');
  assert.deepEqual(suggest(list, 75), [1, 3]);
  assert.deepEqual(suggest([t(1, 90), t(2, 10, { needs: [1] })], 60), [], 'nothing is offered ahead of what it needs');
  assert.deepEqual(toggle(list, [], 2), [1, 2]);
  assert.deepEqual(toggle(list, [1, 2, 5], 1), [5]);
});

test('candidates keep order, follow dependencies and ignore the current filter', () => {
  const w = world();
  const flow = w.add('Draw the booking flow', 'System design', { estimate: 30 });
  w.add('Implement heap insertion', 'DSA', { estimate: 25 });
  const retry = w.add('Explain a retry', 'System design', { estimate: 15 });
  addDependency(w.ctx, retry, flow);
  w.add('Submit the review', 'Architecture', { estimate: 15, dueAt: ist(D, '11:00') });
  w.add('Gym session', 'Gym', { availableAt: ist(D, '18:00') });
  w.add('Kept topic', 'DSA', { shelved: true });
  w.current();
  w.do('scope', { scope: { categoryId: w.cat('Gym') }, current: 'keep' });
  const p = viewDayPlan(w.ctx);
  assert.deepEqual(p.candidates.map((c) => c.title), ['Submit the review', 'Draw the booking flow', 'Explain a retry', 'Implement heap insertion']);
  assert.deepEqual(p.candidates.map((c) => c.why), ['Due in 1 hour', 'System design', 'After “Draw the booking flow”', 'DSA']);
  assert.equal(p.next!.title, 'Gym session');
});

test('a plan shows only its tasks, then says it is done, and expires overnight', () => {
  const w = world();
  w.ctx.saveSettings({ setupDone: true });
  const [a, b] = [w.add('One', 'Architecture'), w.add('Two', 'Architecture')];
  w.add('Three', 'Architecture');
  w.current();
  assert.equal(offered(w), true);
  start(w, [b]);
  assert.equal(w.current(), 'Two', 'a card that is not running gives way');
  assert.equal(offered(w), false);
  assert.deepEqual(viewQueue(w.ctx).excluded.map((t) => t.reason), ['Not in today’s plan', 'Not in today’s plan']);
  w.do('done');
  assert.equal(viewFocus(w.ctx).state, 'plan_done');
  addToDay(w.ctx, [a]);
  assert.equal(w.current(), 'One');
  w.do('done');

  w.at('2026-12-30', '08:00');
  assert.equal(w.current(), 'Three');
  assert.deepEqual([viewFocus(w.ctx).scope.name, offered(w)], [null, true]);
  assert.throws(() => w.do('scope', { scope: { day: true } }), /no plan for today/);
});

test('a running timer is never stopped without asking', () => {
  const w = world();
  w.add('One', 'DSA');
  const b = w.add('Two', 'DSA');
  w.current();
  w.do('start');
  assert.throws(() => start(w, [b]), (e: any) => e.code === 'confirm_scope');
  assert.equal(viewFocus(w.ctx).day.planned, false, 'the refused plan is not saved');
  start(w, [b], 'keep');
  assert.deepEqual([viewFocus(w.ctx).current!.title, viewFocus(w.ctx).current!.running], ['One', true]);
});

test('skipping, ending the day and later work', () => {
  const w = world();
  w.ctx.saveSettings({ setupDone: true });
  const a = w.add('One', 'DSA');
  w.add('Gym session', 'Gym', { availableAt: ist(D, '18:00') });
  w.current();
  skipDay(w.ctx, randomUUID());
  assert.deepEqual([offered(w), w.current()], [false, 'One']);
  start(w, [a]);
  w.do('later', { preset: '1h' });
  assert.equal(viewFocus(w.ctx).state, 'waiting', 'a planned task that comes back today is not finished');
  w.at(D, '11:30');
  assert.equal(w.current(), 'One');
  w.do('done');
  const f = viewFocus(w.ctx);
  assert.deepEqual([f.state, f.nextRelease!.title], ['plan_done', 'Gym session']);
  w.at(D, '18:30');
  assert.equal(w.current(), 'Gym session', 'what opens later today belongs to the plan');
  w.do('end_day');
  w.ctx.db.run("DELETE FROM setting WHERE key = 'dayPlan'");
  assert.equal(offered(w), false, 'no plan is offered after the day was ended');
});

test('new tasks join the plan only when they belong to today', () => {
  const w = world();
  const a = w.add('One', 'DSA');
  w.current();
  assert.equal(add(w, 'Tidy the notes').outsidePlan, false, 'nothing to be outside of');
  start(w, [a]);
  assert.equal(add(w, 'Sort the bookshelf').outsidePlan, true);
  assert.equal(add(w, 'Send the invoice, urgent').outsidePlan, false);
  assert.equal(add(w, 'Call the bank by 5pm').outsidePlan, false);
  assert.deepEqual(viewQueue(w.ctx).eligible.map((t) => t.title), ['Call the bank', 'Send the invoice']);
});
