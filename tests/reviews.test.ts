import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcile, viewFocus, viewQueue } from '../server/focus.ts';
import { viewDay } from '../server/history.ts';
import { listReviews, patchFollow } from '../server/reviews.ts';
import { readFocus } from '../server/selection.ts';
import { previewDates, reconcileRoutines, saveRoutine } from '../server/routines.ts';
import { ist, world, type World } from './helpers.ts';

const heap = (w: World) => {
  const id = w.add('Implement heap insertion', 'DSA');
  w.current();
  w.do('done', { notes: 'sift up' });
  return id;
};

test('T15 finishing a learning task twice schedules exactly one next-day review', () => {
  const w = world();
  const id = w.add('Implement heap insertion', 'DSA');
  w.current();
  const revision = readFocus(w.ctx).revision;
  for (let i = 0; i < 2; i++) w.do('done', {}, id, 'same-command');
  assert.ok(revision);
  assert.equal(w.status(id), 'done');
  const [r] = listReviews(w.ctx);
  assert.equal(listReviews(w.ctx).length, 1);
  assert.deepEqual(r!.states, ['never', 'upcoming']);
  assert.equal(r!.nextDue, '2026-12-30');
  assert.deepEqual(r!.projected.map((p) => p.date), ['2027-01-02', '2027-01-09', '2027-01-23']);
  assert.equal(w.current(), null, 'a future review is not selectable yet');
  assert.equal(viewQueue(w.ctx).excluded[0]!.group, 'waiting');
});

test('T16 a review snoozed past midnight is the same review, overdue, with no credit', () => {
  const w = world();
  heap(w);
  w.at('2026-12-30', '20:00');
  assert.equal(w.current(), 'Review: Implement heap insertion');
  w.do('later', { until: ist('2026-12-31', '09:00') });
  w.at('2026-12-31', '09:30');
  assert.equal(w.current(), 'Review: Implement heap insertion');
  const [r] = listReviews(w.ctx);
  assert.deepEqual(r!.states, ['never', 'overdue']);
  assert.equal(r!.nextDue, '2026-12-30', 'the original due date stays visible');
  assert.equal(w.count("task WHERE kind = 'review'"), 1);
  assert.equal(viewDay(w.ctx, '2026-12-31').reviewSummary.overdue, 1);
});

test('T17 help on 30 Dec, success on 31 Dec, next due 3 Jan', () => {
  const w = world();
  heap(w);
  w.at('2026-12-30', '09:00');
  w.current();
  assert.throws(() => w.do('done'), /how the recall went/);
  w.do('done', { outcome: 'helped' });
  let [r] = listReviews(w.ctx);
  assert.deepEqual([r!.passed, r!.nextDue], [0, '2026-12-31']);
  assert.ok(r!.states.includes('practice'));
  w.at('2026-12-31', '09:00');
  w.current();
  w.do('done', { outcome: 'recalled' });
  [r] = listReviews(w.ctx);
  assert.deepEqual([r!.passed, r!.nextDue, r!.history.length], [1, '2027-01-03', 2]);
  const day = viewDay(w.ctx, '2026-12-31');
  assert.deepEqual(day.reviewSummary, { due: 1, attempted: 1, recalled: 1, untouched: 0, overdue: 0 });
  assert.equal(day.totals.completed, 0, 'a review is not an original completion');
});

test('T18 the final round and a one-off follow-up leave no successor', () => {
  const w = world();
  heap(w);
  for (const d of ['2026-12-30', '2027-01-02', '2027-01-09', '2027-01-23']) {
    w.at(d, '09:00');
    assert.equal(w.current(), 'Review: Implement heap insertion', d);
    w.do('done', { outcome: 'recalled' });
  }
  const [r] = listReviews(w.ctx);
  assert.deepEqual([r!.status, r!.passed, r!.nextTask, r!.history.length], ['completed', 4, null, 4]);

  const one = world();
  one.add('Send the proposal', 'Follow-ups');
  one.current();
  one.do('done');
  one.at('2027-01-01', '09:00');
  assert.equal(one.current(), 'Follow up: Send the proposal');
  one.do('done', { outcome: 'waiting', date: '2027-01-05' });
  assert.equal(one.current(), null);
  one.at('2027-01-05', '09:00');
  assert.equal(one.current(), 'Follow up: Send the proposal');
  one.do('done');
  assert.equal(one.count("task WHERE status = 'open'"), 0);
  assert.equal(listReviews(one.ctx)[0]!.status, 'completed');
  assert.equal(viewDay(one.ctx, '2027-01-05').totals.followups, 1);
});

test('T19 undoing a success restores the round and removes its successor', () => {
  const w = world();
  heap(w);
  w.at('2026-12-30', '09:00');
  w.current();
  const review = viewFocus(w.ctx).current!.id;
  w.do('done', { outcome: 'recalled' });
  assert.equal(listReviews(w.ctx)[0]!.passed, 1);
  w.do('reopen', {}, review);
  const [r] = listReviews(w.ctx);
  assert.deepEqual([r!.passed, r!.nextDue, r!.history.length], [0, '2026-12-30', 0]);
  assert.equal(w.count("task WHERE kind = 'review'"), 1);
  assert.equal(viewDay(w.ctx, '2026-12-30').totals.recalled, 0);
});

test('undoing a review after later work asks to reconcile', () => {
  const w = world();
  heap(w);
  w.at('2026-12-30', '09:00');
  w.current();
  const first = viewFocus(w.ctx).current!.id;
  w.do('done', { outcome: 'recalled' });
  w.at('2027-01-02', '09:00');
  w.current();
  w.do('start');
  assert.throws(() => w.do('reopen', {}, first), /later review was already started/);
  w.do('reopen', { keepLater: true }, first);
  assert.equal(viewFocus(w.ctx).current!.title, 'Review: Implement heap insertion');
  assert.equal(w.count('attempt WHERE reversed = 0'), 0);
});

test('reopening a source suspends its chain; recompletion resumes it', () => {
  const w = world();
  const id = heap(w);
  w.do('reopen', {}, id);
  assert.equal(listReviews(w.ctx)[0]!.status, 'suspended');
  w.at('2026-12-31', '09:00');
  assert.equal(w.current(), 'Implement heap insertion');
  w.do('done');
  const all = listReviews(w.ctx);
  assert.deepEqual([all.length, all[0]!.status, all[0]!.nextDue], [1, 'active', '2027-01-01']);
});

test('stopping a series keeps past attempts, and a new one can start later', () => {
  const w = world();
  const id = heap(w);
  w.at('2026-12-30', '09:00');
  w.current();
  w.do('done', { outcome: 'failed' });
  patchFollow(w.ctx, id, { stop: true });
  assert.deepEqual([listReviews(w.ctx)[0]!.status, listReviews(w.ctx)[0]!.history.length], ['stopped', 1]);
  assert.equal(w.count("task WHERE status = 'open'"), 0);
  patchFollow(w.ctx, id, { again: true });
  assert.equal(listReviews(w.ctx)[0]!.nextDue, '2026-12-31');
});

test('T20 finishing a habit creates no follow-up; only the routine repeats', () => {
  const w = world();
  saveRoutine(w.ctx, null, { title: 'Morning yoga', categoryId: w.cat('Yoga'), days: [0, 1, 2, 3, 4, 5, 6], startTime: '07:00', duration: 20 });
  assert.equal(w.current(), 'Morning yoga');
  w.do('done');
  assert.equal(w.count('followup_plan'), 0);
  assert.equal(w.current(), null);
  w.at('2026-12-30', '06:59');
  assert.equal(w.current(), null);
  w.at('2026-12-30', '07:00');
  assert.equal(w.current(), 'Morning yoga');
});

test('T07 two restarts after three missed days', () => {
  const w = world();
  saveRoutine(w.ctx, null, { title: 'Yoga', categoryId: w.cat('Yoga'), days: [0, 1, 2, 3, 4, 5, 6], startTime: '07:00' });
  reconcile(w.ctx);
  w.do('done');
  w.at('2027-01-02', '08:00');
  reconcileRoutines(w.ctx);
  reconcileRoutines(w.ctx);
  assert.equal(w.count("task WHERE status = 'missed'"), 3);
  assert.equal(w.count("event WHERE action = 'missed'"), 3);
  assert.equal(w.count("task WHERE status = 'open' AND scheduled_date = '2027-01-02'"), 1);
  assert.equal(viewDay(w.ctx, '2026-12-31').missed.length, 1);
});

test('a habit that is still the current card holds back its next occurrence', () => {
  const w = world();
  saveRoutine(w.ctx, null, { title: 'Yoga', categoryId: w.cat('Yoga'), days: [0, 1, 2, 3, 4, 5, 6], startTime: '07:00' });
  w.current();
  w.at('2026-12-30', '08:00');
  assert.equal(w.current(), 'Yoga');
  assert.equal(w.count("task WHERE status = 'open'"), 1);
  w.do('done');
  assert.equal(w.current(), 'Yoga');
  assert.equal(viewFocus(w.ctx).current!.scheduledDate, '2026-12-30');
});

test('routine preview and validation', () => {
  const w = world();
  const gym = { title: 'Gym', categoryId: w.cat('Gym'), days: [1, 3, 5], startTime: '18:00' };
  assert.deepEqual(previewDates(w.ctx, gym), ['2026-12-30', '2027-01-01', '2027-01-04']);
  assert.throws(() => saveRoutine(w.ctx, null, { ...gym, days: [] }), /weekday/);
  assert.throws(() => saveRoutine(w.ctx, null, { ...gym, deadlineTime: '17:00' }), /after the start/);
});
