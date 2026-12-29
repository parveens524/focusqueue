import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planPayload, planWithClaude } from '../server/ai.ts';
import { capture } from '../server/capture.ts';
import { reconcile, viewFocus, viewQueue, focusSelection } from '../server/focus.ts';
import { acceptPlan, autoKeys, catalogPlan, getCapture, rawFromDraft, saveDraft, splitMinutes, validateDraft, viewPlan } from '../server/plans.ts';
import { listReviews } from '../server/reviews.ts';
import { readFocus } from '../server/selection.ts';
import { world, type World } from './helpers.ts';

const TWELVE = 'Prepare me for a Principal Engineer system design interview. Give me 12 systems to design, including Uber and Twitter. Add them to my queue.';
const card = (ref: string, title: string, category: string, estimateMinutes: number, extra = {}) =>
  ({ ref, title, category, estimateMinutes, doneWhen: 'It can be checked', ...extra });
const SAMPLE = {
  goal: 'Backend interview practice', questions: [],
  tasks: [
    card('t1', 'Sketch the reservation flow', 'Interview preparation/System design', 30, { priority: 'high' }),
    card('t2', 'Walk through a payment timeout', 'Interview preparation/System design', 15, { priority: 'high', dependsOn: ['t1'] }),
    card('t3', 'Implement heap insertion', 'Interview preparation/DSA', 25),
    card('t4', 'Rehearse the authorization story', 'Interview preparation/Project deep dives', 20),
  ],
};
const request = (w: World, text: string, requestId: string = crypto.randomUUID()) => capture(w.ctx, { text, requestId, as: 'planning' }).captureId;
const fromCatalog = (w: World, text: string) => {
  const id = request(w, text);
  return { id, draft: saveDraft(w.ctx, id, catalogPlan(w.ctx, getCapture(w.ctx, id)), 'catalog') };
};

test('T01 accepting the sample plan twice', () => {
  const w = world();
  const id = request(w, 'I have 90 minutes today. Prepare me for a backend interview.');
  const draft = saveDraft(w.ctx, id, SAMPLE, 'claude');
  assert.equal(w.count('task'), 0, 'drafts stay out of the queue');
  assert.equal(draft.brief.budgetMinutes, 90);
  for (let i = 0; i < 2; i++) acceptPlan(w.ctx, id, { keys: autoKeys(draft), commandId: 'accept-sample' });
  assert.equal(w.count('task'), 4);
  assert.equal(w.ctx.db.get('SELECT sum(estimate) n FROM task')!.n, 90);
  assert.equal(w.count('dependency'), 1);
  assert.equal(w.current(), 'Sketch the reservation flow');
  assert.equal(viewQueue(w.ctx).excluded.find((t) => t.title.startsWith('Walk'))!.group, 'blocked');
});

test('the 90-minute plan runs end to end when started', () => {
  const w = world();
  const id = request(w, 'I have 90 minutes today.');
  const draft = saveDraft(w.ctx, id, SAMPLE, 'claude');
  w.add('Unrelated', 'Gym', { priority: 'urgent' });
  assert.equal(w.current(), 'Unrelated');
  assert.throws(() => acceptPlan(w.ctx, id, { keys: autoKeys(draft), mode: 'start', commandId: 'start-plan-1' }), /outside that scope/);
  assert.equal(w.count('task'), 1, 'a refused start saves nothing');
  acceptPlan(w.ctx, id, { keys: autoKeys(draft), mode: 'start', current: 'switch', commandId: 'start-plan-2' });
  const seen: string[] = [];
  for (let t = w.current(); t; t = w.current()) { seen.push(t); w.do('done'); }
  assert.deepEqual(seen, SAMPLE.tasks.map((t) => t.title));
});

test('T06b malformed plans save nothing', () => {
  const w = world();
  const id = request(w, 'plan');
  const bad = (change: (t: any) => void) => { const p: any = structuredClone(SAMPLE); change(p); return () => saveDraft(w.ctx, id, p, 'claude'); };
  assert.throws(bad((p) => { p.tasks[0].dependsOn = ['t2']; }), /circular/);
  assert.throws(bad((p) => { p.tasks[0].dependsOn = ['t9']; }), /does not exist/);
  assert.throws(bad((p) => { p.tasks[0].estimateMinutes = -5; }), /malformed/);
  assert.throws(bad((p) => { p.tasks[0].priority = 'extreme'; }), /malformed/);
  assert.throws(bad((p) => { p.tasks[1].ref = 't1'; }), /share the reference/);
  assert.throws(bad((p) => { p.tasks[0].dueAt = '2026-02-31'; }), /not a valid local date/);
  assert.throws(() => saveDraft(w.ctx, id, 'nonsense', 'claude'), /malformed/);
  assert.equal(w.count('task') + w.count('goal'), 0);
  assert.equal(viewPlan(w.ctx, id).input, 'plan', 'the request survives');
});

test('a selected card cannot leave its prerequisite behind', () => {
  const w = world();
  const id = request(w, 'plan');
  saveDraft(w.ctx, id, SAMPLE, 'claude');
  assert.throws(() => acceptPlan(w.ctx, id, { keys: ['t2'], commandId: 'accept-alone' }), /needs “Sketch the reservation flow”/);
  assert.equal(w.count('task'), 0);
});

test('T21 twelve Principal designs, including Uber and Twitter', () => {
  const w = world();
  const { draft } = fromCatalog(w, TWELVE);
  assert.equal(draft.items.length, 12);
  assert.equal(draft.cardCount, 24);
  assert.equal(draft.totalMinutes, 12 * 45);
  assert.deepEqual(draft.items.slice(0, 2).map((i) => i.title), ['Design Uber ride matching', 'Design the Twitter home timeline']);
  assert.equal(new Set(draft.items.map((i) => i.categoryId)).size, 1);
  assert.deepEqual(draft.items.flatMap((i) => i.issues), []);
  assert.deepEqual(draft.notes, []);
});

test('T22 accepting three of twelve leaves nine in draft', () => {
  const w = world();
  const { id, draft } = fromCatalog(w, TWELVE);
  const r = acceptPlan(w.ctx, id, { keys: draft.items.slice(0, 3).map((i) => i.key), commandId: 'three-of-12' });
  assert.deepEqual([r.added, r.cards, r.remaining], [3, 6, 9]);
  assert.equal(viewPlan(w.ctx, id).draft!.items.length, 9);
  reconcile(w.ctx);
  assert.equal(w.count("task WHERE status = 'open'"), 6);
  assert.ok(viewFocus(w.ctx).current);
});

test('T23 the same direct request twice saves one batch and keeps the current card', () => {
  const w = world();
  w.add('Already working', 'Gym', { priority: 'low' });
  w.current();
  for (let i = 0; i < 2; i++) {
    const id = request(w, TWELVE, 'direct-request');
    if (viewPlan(w.ctx, id).status !== 'accepted') {
      const draft = saveDraft(w.ctx, id, catalogPlan(w.ctx, getCapture(w.ctx, id)), 'catalog');
      acceptPlan(w.ctx, id, { keys: autoKeys(draft), commandId: 'direct-request:direct' });
    }
  }
  assert.equal(w.count('scenario'), 12);
  assert.equal(w.count('task'), 25);
  assert.equal(w.current(), 'Already working');
});

test('T24 focus on three designs starting with Twitter', () => {
  const w = world();
  const { id, draft } = fromCatalog(w, TWELVE);
  w.add('Already working', 'Gym', { priority: 'urgent' });
  w.current();
  w.do('start');
  acceptPlan(w.ctx, id, { keys: autoKeys(draft), commandId: 'accept-all-12' });
  const r = capture(w.ctx, { text: 'Focus on Uber, Twitter and hotel booking. Start with Twitter.', requestId: 'focus-three' });
  assert.ok(r.kind === 'command' && r.command.type === 'selection');
  const { taskIds, startId } = r.command;
  const go = (current?: 'switch') => focusSelection(w.ctx, { taskIds, startId: startId!, current, revision: readFocus(w.ctx).revision });
  assert.throws(() => go(), /switch now/);
  go('switch');
  const f = viewFocus(w.ctx);
  assert.equal(f.current!.scenario!.title, 'Design the Twitter home timeline');
  assert.deepEqual([f.selection!.total, f.selection!.minutes], [6, 135]);
  assert.equal(new Set(viewQueue(w.ctx).excluded.filter((t) => t.group === 'filtered' && t.scenarioId).map((t) => t.scenarioId)).size, 9);
  for (let i = 0; i < 6; i++) { reconcile(w.ctx); w.do('done'); }
  assert.equal(viewFocus(w.ctx).state, 'selection_done');
  w.do('clear_selection');
  assert.ok(w.current());
});

test('T25 completing Uber schedules a review for Uber only', () => {
  const w = world();
  const { id, draft } = fromCatalog(w, TWELVE);
  acceptPlan(w.ctx, id, { keys: autoKeys(draft), commandId: 'accept-all-12' });
  w.current();
  w.do('done');
  assert.equal(listReviews(w.ctx).length, 0, 'the first card alone earns no review');
  assert.equal(w.current(), 'Trace two riders competing for one Uber driver');
  w.do('done');
  const reviews = listReviews(w.ctx);
  assert.deepEqual(reviews.map((r) => r.title), ['Design Uber ride matching']);
  assert.match(reviews[0]!.prompt!, /^Two riders choose the same driver/);
  assert.equal(w.count("task WHERE kind = 'task' AND status = 'open'"), 22);
});

test('T26 a mixed request offline is kept for Claude, with nothing invented', async () => {
  const w = world();
  const text = 'Prepare Uber design, heap insertion and my authorization story';
  const id = request(w, text);
  assert.throws(() => catalogPlan(w.ctx, getCapture(w.ctx, id)), /saved for Claude/);
  await assert.rejects(planWithClaude(w.ctx, getCapture(w.ctx, id), { complete: async () => ({}) }), /Turn on Claude/);
  assert.equal(viewPlan(w.ctx, id).input, text);
  assert.equal(w.count('task'), 0);
});

test('T27 a 120-minute ride-matching exercise', () => {
  const w = world();
  const { draft } = fromCatalog(w, 'Design Uber ride matching in two hours. Exclude payments, surge pricing and route planning.');
  assert.equal(draft.items.length, 1);
  const cards = draft.items[0]!.cards;
  assert.deepEqual(cards.map((c) => c.estimateMinutes), [30, 30, 30, 30]);
  assert.deepEqual(cards.map((c) => c.part), [1, 1, 2, 2]);
  assert.deepEqual(draft.brief.exclusions, ['payments', 'surge pricing', 'route planning']);
  assert.ok(!/payment|surge|pricing|billing|route/i.test(cards.map((c) => c.title + c.doneWhen).join()));
  assert.deepEqual(splitMinutes(150, 30), [[30, 30], [30, 30], [30]]);
});

test('T28 finishing part one resumes at card three; one series after card four', () => {
  const w = world();
  const { id, draft } = fromCatalog(w, 'Design Uber ride matching in two hours.');
  acceptPlan(w.ctx, id, { keys: autoKeys(draft), commandId: 'accept-uber' });
  w.current();
  w.do('done');
  const r = w.do('done', { notes: 'cutoff 15 s', artifact: 'https://example.com/lookup' });
  assert.equal(r.message, 'Part 1 complete · 60 minutes remaining.');
  w.ctx.db.close();
  w.ctx.db.open();
  assert.equal(w.current(), 'Trace two riders competing for one driver');
  assert.deepEqual(viewFocus(w.ctx).current!.scenario!.earlier, [{ title: 'Draw a nearby-driver lookup that excludes stale positions', notes: 'cutoff 15 s', artifact: 'https://example.com/lookup' }]);
  w.do('done');
  assert.equal(listReviews(w.ctx).length, 0);
  assert.equal(w.do('done').message, 'Exercise complete.');
  assert.equal(listReviews(w.ctx).length, 1);
});

test('T32 vague, excluded and oversized cards are held, not saved', () => {
  const w = world();
  const id = request(w, 'Design booking. Exclude payments.');
  const draft = saveDraft(w.ctx, id, {
    goal: 'Booking', questions: [], tasks: [
      card('ok', 'Draw the conditional inventory update for one room', 'System design', 30),
      card('long', 'Draw every table in the booking schema', 'System design', 90),
      card('vague', 'Study databases', 'System design', 30),
      card('pay', 'Trace a payment refund to the ledger', 'System design', 20),
      card('cat', 'Record a two-minute introduction', 'Interview preparation/Speaking', 10),
    ],
  }, 'claude');
  assert.deepEqual(autoKeys(draft), ['ok']);
  const r = acceptPlan(w.ctx, id, { keys: draft.items.map((i) => i.key), commandId: 'accept-some' });
  assert.deepEqual([r.added, r.held.length, r.remaining], [1, 4, 4]);
  assert.equal(w.count('task'), 1);
});

test('equivalent work is linked, repeats need confirmation, extending keeps the goal', () => {
  const w = world();
  const first = fromCatalog(w, 'Design Uber ride matching');
  const r1 = acceptPlan(w.ctx, first.id, { keys: ['uber-ride-matching'], commandId: 'accept-uber' });
  const again = fromCatalog(w, 'Design Uber ride matching');
  const r2 = acceptPlan(w.ctx, again.id, { keys: ['uber-ride-matching'], commandId: 'accept-again' });
  assert.deepEqual([r2.added, r2.linked], [0, ['Design Uber ride matching']]);
  const more = request(w, 'Give me five more focused on consistency.');
  w.ctx.db.update('capture', more, { goal_id: r1.goalId });
  const draft = saveDraft(w.ctx, more, catalogPlan(w.ctx, getCapture(w.ctx, more)), 'catalog');
  assert.equal(draft.items.length, 5);
  assert.ok(draft.items.every((i) => i.tags.includes('consistency') && i.key !== 'uber-ride-matching'));
  assert.equal(acceptPlan(w.ctx, more, { keys: autoKeys(draft), commandId: 'accept-more' }).goalId, r1.goalId);
  w.current();
  w.do('done');
  w.do('choose', {}, viewQueue(w.ctx).eligible.find((t) => /Uber driver/.test(t.title))!.id);
  w.do('done');
  const third = fromCatalog(w, 'Design Uber ride matching');
  assert.match(third.draft.items[0]!.issues[0]!, /already completed/);
  const repeat = acceptPlan(w.ctx, third.id, { keys: ['uber-ride-matching'], resolutions: { 'uber-ride-matching': 'add' }, commandId: 'accept-repeat' });
  assert.equal(repeat.added, 1);
});

test('editing a draft revalidates it, and accepted tasks are never regenerated', () => {
  const w = world();
  const id = request(w, 'plan');
  const draft = saveDraft(w.ctx, id, SAMPLE, 'claude');
  const raw = rawFromDraft(draft);
  raw.items = raw.items.slice(2);
  assert.equal(saveDraft(w.ctx, id, raw, 'manual').totalMinutes, 45);
  acceptPlan(w.ctx, id, { keys: ['t3', 't4'], commandId: 'accept-rest' });
  assert.throws(() => saveDraft(w.ctx, id, SAMPLE, 'claude'), /already finished/);
});

test('over budget is reported, never squeezed', () => {
  const w = world();
  const d = validateDraft(w.ctx, SAMPLE, { input: 'I have 30 minutes today', source: 'claude' });
  assert.equal(d.totalMinutes, 90);
  assert.deepEqual(d.items.map((i) => i.fits), [true, false, false, false]);
  assert.match(d.notes[0]!, /60 minutes remain/);
});

test('the Claude payload holds only the request and planning context, redacted', async () => {
  const w = world();
  w.ctx.saveSettings({ ai: { enabled: true, model: 'claude-opus-5-6', redact: ['Acme'], retainInput: true } });
  w.add('Secret existing task', 'Gym', { notes: 'private' });
  const id = request(w, 'Plan my acme migration review');
  const payload = planPayload(w.ctx, getCapture(w.ctx, id));
  assert.equal(payload.request, 'Plan my [redacted] migration review');
  assert.ok(!JSON.stringify(payload).includes('Secret existing task'));
  let sent = '';
  const raw = await planWithClaude(w.ctx, getCapture(w.ctx, id), { complete: async (_s, _sys, user) => { sent = user; return SAMPLE; } });
  assert.deepEqual(JSON.parse(sent), payload);
  assert.equal(saveDraft(w.ctx, id, raw, 'claude').items.length, 4);
});

test('every catalog entry survives its own validator', () => {
  const w = world();
  for (const text of ['Give me 12 systems to design', 'Design Uber, Twitter, hotel booking, WhatsApp, rate limiter, ledger, video streaming, notifications, authorization service, log search, job scheduler and autocomplete in two hours']) {
    const { draft } = fromCatalog(w, text);
    assert.equal(draft.items.length, 12);
    assert.deepEqual(draft.items.flatMap((i) => i.issues), []);
  }
});
