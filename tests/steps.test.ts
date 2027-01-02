import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineTarget, reconcileDaily } from '../server/daily.ts';
import { getTask, patchCategory, patchTask, viewTask } from '../server/tasks.ts';
import { listRoutines, reconcileRoutines, saveRoutine } from '../server/routines.ts';
import { byPhase, fillSteps, stepLines, suggestSteps, toList } from '../server/steps.ts';
import { world, type World } from './helpers.ts';

const daily = (w: World, target = 'dsa') => {
  reconcileDaily(w.ctx);
  const s = w.ctx.db.get('SELECT task_id FROM daily_slot WHERE local_date = ? AND target = ?', w.ctx.today(), target)!;
  return viewTask(w.ctx, getTask(w.ctx, s.task_id));
};

test('the daily DSA task lists its steps, also when it was created before steps existed', () => {
  const w = world();
  const { daily: saved } = w.ctx.settings;
  // As an earlier version stored it.
  w.ctx.saveSettings({ daily: saved.map(({ steps: _s, ...t }) => t) });
  const t = daily(w);
  assert.match(t.checklist[0]!, /^Start: Go to https:\/\/www\.geeksforgeeks\.org\/problem-of-the-day\?/);
  assert.equal(t.checklist.at(-1), 'Finish: Raise a PR to GitHub');
  w.ctx.db.run("UPDATE task SET checklist = '[]' WHERE id = ?", t.id);
  assert.deepEqual(daily(w).checklist, t.checklist);
});

test('steps set on a target apply today and every day after', () => {
  const w = world();
  const first = daily(w);
  defineTarget(w.ctx, 'dsa', { steps: ['Solve it', 'Push it'] });
  assert.deepEqual(daily(w).checklist, ['Solve it', 'Push it']);
  w.ctx.db.run("UPDATE task SET status = 'canceled' WHERE id = ?", first.id);
  w.at('2026-12-30', '08:00');
  const next = daily(w);
  assert.notEqual(next.id, first.id);
  assert.deepEqual(next.checklist, ['Solve it', 'Push it']);
  // Steps written for one day stay on that task.
  patchTask(w.ctx, next.id, next.revision, { checklist: ['Only today'] });
  assert.deepEqual(daily(w).checklist, ['Only today']);
  assert.deepEqual(w.ctx.settings.daily.find((t) => t.id === 'dsa')!.steps, ['Solve it', 'Push it']);
});

test('a routine keeps its steps from one day to the next', () => {
  const w = world();
  const id = saveRoutine(w.ctx, null, { title: 'Gym', categoryId: w.cat('Gym'), days: [0, 1, 2, 3, 4, 5, 6], startTime: '18:00', missedPolicy: 'expire' });
  const last = () => viewTask(w.ctx, w.ctx.db.get('SELECT * FROM task WHERE routine_id = ? ORDER BY id DESC LIMIT 1', id)!);
  const first = last();
  patchTask(w.ctx, first.id, first.revision, { checklist: ['Warm up', 'Lift'] });
  w.at('2026-12-31', '08:00');
  reconcileRoutines(w.ctx);
  assert.notEqual(last().id, first.id);
  assert.deepEqual(last().checklist, ['Warm up', 'Lift']);
});

test('steps are grouped into phases and keep their order', () => {
  const list = ['Start: Open https://a.test/x?y=1', 'start: Read it twice', 'Code it', 'Note: check edge cases', 'Finish: Raise a PR'];
  const s = byPhase(list);
  assert.deepEqual(s, { Start: ['Open https://a.test/x?y=1', 'Read it twice'], Do: ['Code it', 'Note: check edge cases'], Finish: ['Raise a PR'] });
  assert.deepEqual(byPhase(toList(s)), s);
  assert.deepEqual(stepLines('1. Open it\n\n- Code it\n3 tests pass'), ['Open it', 'Code it', '3 tests pass']);
});

test('suggestions follow the category, ask for details and leave out what was not given', () => {
  const dsa = suggestSteps('DSA', 'Read about heaps');
  assert.deepEqual(dsa.asks.map((a) => a.name), ['link', 'folder']);
  const filled = fillSteps(dsa.steps, { folder: '~/Practice/$& x' });
  assert.ok(filled.includes('Finish: Run `cd ~/Practice/$& x`'));
  assert.equal(filled.some((s) => s.includes('{') || s.startsWith('Start: Open')), false);
  assert.match(suggestSteps('Inbox', 'Reply to the recruiter').steps[0]!, /last message/);
  assert.equal(suggestSteps('Inbox', 'Tidy the shelf').steps.length, 6);
});

test('a routine holds its own steps, and today’s open task follows them', () => {
  const w = world();
  const base = { title: 'Yoga', categoryId: w.cat('Yoga'), days: [0, 1, 2, 3, 4, 5, 6], startTime: '07:00', duration: 20 };
  const id = saveRoutine(w.ctx, null, { ...base, startDate: '2026-12-30', steps: ['Roll out the mat'] });
  assert.equal(w.ctx.db.get('SELECT count(*) n FROM task WHERE routine_id = ?', id)!.n, 0);
  w.at('2026-12-30', '08:00');
  reconcileRoutines(w.ctx);
  const task = () => viewTask(w.ctx, w.ctx.db.get('SELECT * FROM task WHERE routine_id = ? ORDER BY id DESC LIMIT 1', id)!);
  assert.deepEqual([task().checklist, task().estimate], [['Roll out the mat'], 20]);
  saveRoutine(w.ctx, id, { ...base, duration: 30, steps: ['Warm up', 'Stretch'] });
  assert.deepEqual([task().checklist, task().estimate], [['Warm up', 'Stretch'], 30]);
  saveRoutine(w.ctx, id, { ...base, duration: 30 });
  assert.deepEqual(listRoutines(w.ctx)[0]!.steps, ['Warm up', 'Stretch'], 'leaving steps out keeps them');
});

test('a DSA routine fills the DSA target instead of adding a second task', () => {
  const w = world();
  saveRoutine(w.ctx, null, { title: 'Solve a DSA problem', categoryId: w.cat('DSA'), days: [0, 1, 2, 3, 4, 5, 6], startTime: '08:00', steps: ['Solve it'] });
  const t = daily(w);
  assert.deepEqual([t.title, t.checklist], ['Solve a DSA problem', ['Solve it']]);
  assert.equal(w.ctx.db.get("SELECT count(*) n FROM task WHERE category_id = ? AND status = 'open'", w.cat('DSA'))!.n, 1);
  w.do('end_day');
  // The next day's target moves to that day's task, and the unfinished one is recorded as missed.
  w.at('2026-12-30', '09:00');
  reconcileRoutines(w.ctx);
  const next = daily(w);
  assert.deepEqual([next.id === t.id, next.scheduledDate], [false, '2026-12-30']);
});

test('a category can give its new tasks their first steps', () => {
  const w = world();
  const id = w.cat('Yoga');
  const old = w.add('Before', 'Yoga');
  patchCategory(w.ctx, id, { starterSteps: ['Start: Roll out the mat', 'Do the main session'] });
  const steps = (task: number) => viewTask(w.ctx, getTask(w.ctx, task)).checklist;
  assert.deepEqual(steps(w.add('Stretch', 'Yoga')), ['Start: Roll out the mat', 'Do the main session']);
  assert.deepEqual(steps(w.add('Own steps', 'Yoga', { checklist: ['Only this'] })), ['Only this']);
  assert.deepEqual(steps(w.add('Recall', 'Yoga', { kind: 'review' })), []);
  assert.deepEqual(steps(w.add('Elsewhere', 'Gym')), []);
  assert.deepEqual(steps(old), [], 'tasks that already exist are left alone');

  patchCategory(w.ctx, w.cat('DSA'), { starterSteps: ['Generic step'] });
  assert.match(daily(w).checklist[0]!, /geeksforgeeks/, 'a daily target keeps its own steps');
});
