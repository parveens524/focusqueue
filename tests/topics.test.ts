import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planPayload } from '../server/ai.ts';
import { buildApp } from '../server/app.ts';
import { capture } from '../server/capture.ts';
import { reconcileDaily, viewDaily } from '../server/daily.ts';
import { viewQueue } from '../server/focus.ts';
import { saveInterview } from '../server/interviews.ts';
import { acceptPlan, catalogPlan, getCapture, saveDraft, viewPlan } from '../server/plans.ts';
import { rank } from '../server/selection.ts';
import { parseTopics } from '../server/topics.ts';
import { ist, world, type World } from './helpers.ts';

const LIST = 'Kafka\nRedis\nPython decorators\nDesign Uber\nConsistent hashing\nDynamoDB partitioning';
const LOCKING: [string, number][] = [
  ['Understand distributed locking using a real-world example', 15], ['Understand Redis-based distributed locking', 20], ['Explore lock expiration and failure scenarios', 15],
  ['Understand fencing tokens', 15], ['Implement a distributed lock in Node.js', 30], ['Apply distributed locking to hotel booking', 20], ['Practice an interview explanation', 15],
];
const slug = (s: string) => s.toLowerCase().replace(/\W+/g, '-');
const item = (topic: string, category: string, cards: [string, number][] = LOCKING, extra = {}) => ({
  key: slug(topic), title: `${topic} in practice`, aliases: [], category, tags: [topic.toLowerCase()], reason: 'Core topic', reviewPrompt: `Explain ${topic}`, scope: 'in',
  cards: cards.map(([title, estimateMinutes], n) => ({ ref: `${slug(topic)}-${n}`, title, description: '', doneWhen: 'It can be checked', estimateMinutes, priority: null, checklist: [], part: 1, partTitle: null, relevance: '', dependsOn: [], availableAt: null, dueAt: null })),
  ...extra,
});
const plan = (items: object[]) => ({ goal: 'Topics', brief: { role: null, topic: 'Topics', count: null, requiredExamples: [], allowedTopics: [], exclusions: [], budgetMinutes: null, assumptions: [] }, items, questions: [] });

function client(w: World, reply: (user: any) => object, on = true) {
  if (on) w.ctx.saveSettings({ ai: { ...w.ctx.settings.ai, enabled: true } });
  const sent: any[] = [];
  const app = buildApp(w.ctx, { planner: { complete: async (_s, _sys, user) => { sent.push(JSON.parse(user)); return reply(JSON.parse(user)); } } });
  const post = async (url: string, payload: object) => { const r = await app.inject({ method: 'POST', url, payload, headers: { host: '127.0.0.1:4310', 'x-focusqueue': '1' } }); return { status: r.statusCode, body: r.json() }; };
  let n = 0;
  const topics = async (text: string) => {
    const c = await post('/api/captures', { text, requestId: `topics-${n++}-request` });
    assert.equal(c.body.kind, 'planning');
    return post(`/api/plans/${c.body.captureId}/generate`, { engine: 'auto' });
  };
  return { topics, sent };
}

test('topics are told apart from tasks', () => {
  assert.deepEqual(parseTopics('Distributed Locking'), ['Distributed Locking']);
  assert.deepEqual(parseTopics(LIST), LIST.split('\n'));
  assert.deepEqual(parseTopics('Kafka, Redis, kafka'), ['Kafka', 'Redis']);
  assert.deepEqual(parseTopics('1. Kafka\n- Node.js event loop\n* Redis.'), ['Kafka', 'Node.js event loop', 'Redis']);
  assert.deepEqual(parseTopics('Kafka, Redis and DynamoDB'), ['Kafka', 'Redis', 'DynamoDB']);
  assert.deepEqual(parseTopics('locks and deadlocks'), ['locks and deadlocks']);
  assert.deepEqual(parseTopics('Design Uber, rate limiter in two hours'), []);
  assert.deepEqual(parseTopics('learn sourdough'), ['sourdough']);
  assert.deepEqual(parseTopics('topics: stoicism, sourdough'), ['stoicism', 'sourdough']);
  for (const s of ['Buy milk', 'Gym', 'Milk\nEggs\nBread', 'Fix the Redis cache', 'Kafka tomorrow at 5pm', 'Redis for 20 minutes', 'Implement heap insertion',
    'Give me 12 systems to design', 'Upgrade went wrong. Look at Kafka.', 'Dentist appointment', 'Send the API review to Sam']) assert.deepEqual(parseTopics(s), [], s);
});

test('one topic becomes a queued learning sequence with nothing else to fill in', async () => {
  const w = world();
  const { topics, sent } = client(w, () => plan([item('Distributed Locking', 'Interview preparation/Distributed systems')]));
  const r = await topics('Distributed Locking');
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.status, r.body.receipt.added, r.body.receipt.cards, r.body.receipt.missing], ['accepted', 1, 7, []]);
  assert.deepEqual([sent[0].topics, sent[0].level], [['Distributed Locking'], 'Principal Engineer']);
  assert.equal(w.count("category WHERE name = 'Distributed systems'"), 1);
  assert.equal(w.ctx.db.get('SELECT sum(estimate) n FROM task')!.n, 130);
  assert.equal(w.count('dependency'), 6);
  const seen: string[] = [];
  for (let t = w.current(); t; t = w.current()) { seen.push(t); w.do('done'); }
  assert.deepEqual(seen, LOCKING.map(([t]) => t), 'cards arrive in learning order');
  assert.equal(w.count("followup_plan WHERE mode = 'series'"), 1, 'finishing the topic starts one revision series');
});

test('a topic entered again is recognized and not sent', async () => {
  const w = world();
  const { topics, sent } = client(w, (u) => plan(u.topics.map((t: string) => item(t, 'Interview preparation/System design'))));
  await topics('Kafka');
  const again = await topics('kafka');
  assert.deepEqual([again.status, again.body.error, sent.length], [409, 'already_planned', 1]);
  const mixed = await topics('Kafka\nRedis');
  assert.deepEqual(sent[1].topics, ['Redis']);
  assert.equal(sent[1].request, 'Redis');
  assert.deepEqual([mixed.body.receipt.added, mixed.body.receipt.linked, mixed.body.receipt.missing], [1, ['Kafka'], []]);
  assert.equal(w.count('scenario'), 2);
});

test('a list: clear topics are queued, problem ones are held, and omissions are reported', async () => {
  const w = world();
  const { topics } = client(w, () => plan([
    item('Kafka', 'Interview preparation/Distributed systems'), item('Redis', 'Interview preparation/Distributed systems'),
    item('Python decorators', 'Interview preparation/Languages', [['Trace every call through three stacked decorators', 90]]),
    item('Consistent hashing', 'No such area/Hashing'),
  ]));
  const r = (await topics(LIST)).body;
  assert.deepEqual([r.receipt.added, r.receipt.held.length, r.receipt.remaining], [2, 0, 2]);
  assert.deepEqual(r.receipt.missing, ['Design Uber', 'DynamoDB partitioning']);
  assert.deepEqual(r.draft.items.map((i: any) => i.key), ['python-decorators', 'consistent-hashing']);
  assert.equal(w.count("category WHERE name = 'Distributed systems'"), 1);
  assert.equal(w.count("area WHERE name = 'No such area'"), 0);
});

test('without Claude, catalog topics still work and the rest wait untouched', async () => {
  const w = world();
  const { topics, sent } = client(w, () => ({}), false);
  assert.equal((await topics('Design Uber, Design Twitter')).body.receipt.cards, 4);
  const r = await topics(LIST);
  assert.equal(r.body.error, 'needs_claude');
  assert.match(r.body.message, /no plan for Kafka, Redis, Python decorators, Consistent hashing, DynamoDB partitioning/);
  assert.deepEqual([sent.length, w.count('task')], [0, 4]);
});

test('an upcoming interview lifts matching topics, and one fills the daily slot', async () => {
  const w = world();
  const { topics } = client(w, (u) => plan(u.topics.map((t: string) => item(t, 'Interview preparation/Distributed systems', [[`Trace one failure in ${t} end to end`, 20]]))));
  await topics('Kafka\nRedis');
  w.do('end_day');
  assert.equal(viewQueue(w.ctx).eligible[0]!.scenario, 'Kafka in practice');
  saveInterview(w.ctx, null, { company: 'Acme', startAt: ist('2026-12-31', '10:00'), competencies: ['redis'] });
  assert.match(rank(w.ctx).eligible[0]!.reason, /Interview at Acme .*redis/);
  reconcileDaily(w.ctx);
  const s = viewDaily(w.ctx).slots.find((x) => x.id === 'topics')!;
  assert.deepEqual([s.status, s.title], ['planned', 'Trace one failure in Redis end to end']);
  assert.equal(w.ctx.db.get('SELECT s.title FROM task t JOIN scenario s ON s.id = t.scenario_id WHERE t.id = ?', s.taskId!)!.title, 'Redis in practice');
});

test('too many topics are refused, and redaction applies to them', () => {
  const w = world();
  assert.throws(() => capture(w.ctx, { text: Array.from({ length: 21 }, (_, n) => `Kafka part ${n}`).join('\n'), requestId: 'too-many-topics' }), /up to 20/);
  w.ctx.saveSettings({ ai: { ...w.ctx.settings.ai, redact: ['Acme'] } });
  const { captureId } = capture(w.ctx, { text: 'Acme Kafka', requestId: 'redacted-topic' });
  assert.deepEqual(planPayload(w.ctx, getCapture(w.ctx, captureId)).topics, ['[redacted] Kafka']);
});

test('a partly accepted draft does not claim the accepted items are missing', () => {
  const w = world();
  const { captureId } = capture(w.ctx, { text: 'Give me 12 systems to design, including Uber', requestId: 'partial-accept', as: 'planning' });
  const d = saveDraft(w.ctx, captureId, catalogPlan(w.ctx, getCapture(w.ctx, captureId)), 'catalog');
  acceptPlan(w.ctx, captureId, { keys: [d.items[0]!.key], commandId: 'accept-one' });
  assert.deepEqual(viewPlan(w.ctx, captureId).draft!.notes, []);
});
