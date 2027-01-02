import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildApp } from '../server/app.ts';
import { dailyBackup, listBackups, manualBackup, restore, restoreByName } from '../server/backup.ts';
import { Ctx } from '../server/context.ts';
import { Store } from '../server/db.ts';
import { reconcile, viewFocus } from '../server/focus.ts';
import { saveRoutine } from '../server/routines.ts';
import { ist, world } from './helpers.ts';

const offline = { planner: { complete: async () => { throw new Error('offline'); } }, fetcher: async () => { throw new Error('offline'); } };
function client(ctx: Ctx, opts = {}) {
  const app = buildApp(ctx, { ...offline, ...opts });
  return async (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method, url, payload, headers: { host: '127.0.0.1:4310', 'x-focusqueue': '1', ...headers } });
    return { status: r.statusCode, body: /json/.test(String(r.headers['content-type'])) ? r.json() : r.body, headers: r.headers };
  };
}

test('T10 capture, selection, completion, history and export work with no model or network', async () => {
  const w = world();
  const api = client(w.ctx);
  const made = await api('POST', '/api/captures', { text: 'Write the summary', requestId: 'offline-1' });
  assert.equal(made.body.focus.current.title, 'Write the summary');
  const { revision, current } = made.body.focus;
  const done = await api('POST', '/api/focus/actions', { action: 'done', taskId: current.id, revision, commandId: 'offline-done' });
  assert.equal(done.status, 200);
  assert.equal(done.body.today.completed, 1);
  assert.equal((await api('GET', '/api/history')).body.completed[0].title, 'Write the summary');
  const csv = await api('GET', '/api/history/export?from=2026-12-29&to=2026-12-29&format=csv');
  assert.match(csv.body, /Write the summary/);
  // A failed model call keeps the request.
  await api('PATCH', '/api/settings', { ai: { enabled: true, model: 'claude-opus-5-6', redact: [], retainInput: true } });
  const plan = await api('POST', '/api/captures', { text: 'Prepare me for a coding interview', requestId: 'offline-2' });
  assert.equal(plan.body.kind, 'planning');
  assert.equal((await api('POST', `/api/plans/${plan.body.captureId}/generate`, { engine: 'claude' })).status, 500);
  assert.equal((await api('GET', '/api/plans')).body.plans[0].input, 'Prepare me for a coding interview');
});

test('T12 restoring into an empty data directory matches the snapshot', () => {
  const w = world();
  saveRoutine(w.ctx, null, { title: 'Yoga', categoryId: w.cat('Yoga'), days: [2], startTime: '07:00' });
  w.add('Heap', 'DSA', { priority: 'high' });
  assert.equal(w.current(), 'Heap');
  w.do('done');
  w.ctx.saveSettings({ interviewBuffer: 45 });
  reconcile(w.ctx);
  const tables = ['area', 'category', 'task', 'focus', 'routine', 'event', 'followup_plan', 'setting', 'session'];
  const dump = (c: Ctx) => tables.map((t) => c.db.all(`SELECT * FROM ${t}`));
  const name = manualBackup(w.ctx);
  const before = dump(w.ctx);
  const fresh = new Ctx(new Store(join(w.dir, 'empty', 'focusqueue.db')), { clock: () => ist('2026-12-29', '10:00'), backupDir: join(w.dir, 'other-backups') });
  restore(fresh, join(w.dir, 'backups', name));
  assert.deepEqual(dump(fresh), before);
  assert.equal(viewFocus(fresh).current!.title, 'Yoga');
});

test('backups rotate daily, and a bad file never replaces live data', () => {
  const w = world();
  for (let d = 10; d < 20; d++) { w.at(`2027-01-${d}`, '08:00'); assert.ok(dailyBackup(w.ctx)); assert.equal(dailyBackup(w.ctx), null); }
  assert.deepEqual(readdirSync(join(w.dir, 'backups')).sort()[0], 'focusqueue-daily-2027-01-13.db');
  assert.equal(listBackups(w.ctx).length, 7);
  w.add('Keep me', 'Gym');
  writeFileSync(join(w.dir, 'backups', 'focusqueue-bad.db'), 'not a database');
  assert.throws(() => restoreByName(w.ctx, 'focusqueue-bad.db'), /not a usable/);
  assert.throws(() => restoreByName(w.ctx, '../live/focusqueue.db'), /Unknown backup/);
  assert.equal(w.count("task WHERE title = 'Keep me'"), 1);
  const { safety } = restoreByName(w.ctx, 'focusqueue-daily-2027-01-19.db');
  assert.equal(w.count("task WHERE title = 'Keep me'"), 0);
  restoreByName(w.ctx, safety);
  assert.equal(w.count("task WHERE title = 'Keep me'"), 1);
});

test('requests from other sites and hosts are refused', async () => {
  const w = world();
  const api = client(w.ctx, { allowedPorts: () => [4310] });
  assert.equal((await api('GET', '/api/focus')).status, 200);
  assert.equal((await api('GET', '/api/focus', undefined, { host: 'evil.example' })).body.error, 'bad_host');
  assert.equal((await api('GET', '/api/focus', undefined, { host: '127.0.0.1:9999' })).body.error, 'bad_host');
  assert.equal((await api('GET', '/api/focus', undefined, { 'sec-fetch-site': 'cross-site' })).body.error, 'bad_origin');
  const write = { text: 'x', requestId: 'cross-site-1' };
  assert.equal((await api('POST', '/api/captures', write, { origin: 'https://evil.example' })).body.error, 'bad_origin');
  assert.equal((await api('POST', '/api/captures', write, { 'x-focusqueue': '' })).body.error, 'missing_header');
  assert.equal(w.count('capture'), 0);
});

test('invalid bodies return 422, and a conflict carries a stable code', async () => {
  const w = world();
  const api = client(w.ctx);
  assert.equal((await api('POST', '/api/captures', { requestId: 'no-text-here' })).status, 422);
  assert.equal((await api('PATCH', '/api/settings', { zone: 'Mars/Base' })).status, 422);
  assert.equal((await api('GET', '/api/history?date=2026-02-31')).status, 422);
  assert.equal((await api('GET', '/api/tasks/999')).status, 404);
  const stale = await api('POST', '/api/focus/actions', { action: 'resume', revision: -1, commandId: 'stale-one' });
  assert.deepEqual([stale.status, stale.body.error], [409, 'stale_focus']);
});

test('direct add over HTTP enqueues once and reports what it did', async () => {
  const w = world();
  const api = client(w.ctx);
  const text = 'Give me 12 systems to design, including Uber and Twitter. Add them to my queue.';
  for (let i = 0; i < 2; i++) {
    const c = await api('POST', '/api/captures', { text, requestId: 'direct-http' });
    const g = await api('POST', `/api/plans/${c.body.captureId}/generate`, { engine: 'catalog' });
    assert.equal(g.status, 200);
    assert.equal(g.body.receipt.cards, 24);
  }
  assert.equal(w.count('task'), 24);
});

test('a source cannot be enabled without passing its check', async () => {
  const w = world();
  const api = client(w.ctx);
  const reading = w.ctx.settings.reading;
  reading.sources[0]!.enabled = true;
  const r = await api('PATCH', '/api/settings', { reading });
  assert.equal(r.body.reading.sources[0].enabled, false);
});

test('archiving a category with open tasks needs a decision', async () => {
  const w = world();
  const api = client(w.ctx);
  const id = w.add('Lift', 'Gym');
  const refused = await api('PATCH', `/api/categories/${w.cat('Gym')}`, { archived: true });
  assert.equal(refused.body.error, 'open_tasks');
  assert.equal((await api('PATCH', `/api/categories/${w.cat('Gym')}`, { archived: true, openTasks: w.cat('Yoga') })).status, 200);
  assert.equal(w.ctx.db.get('SELECT category_id c FROM task WHERE id = ?', id)!.c, w.cat('Yoga'));
  w.add('Stretch', 'Yoga');
  await api('PATCH', `/api/areas/${w.ctx.db.get("SELECT id FROM area WHERE name = 'Personal'")!.id}`, { paused: true });
  assert.equal((await api('GET', '/api/queue')).body.excluded[0].group, 'paused');
});

test('the capture preview describes text without storing it', async () => {
  const w = world();
  const app = buildApp(w.ctx);
  const read = async (text: string) => (await app.inject({ method: 'POST', url: '/api/captures/preview', payload: { text }, headers: { host: '127.0.0.1:4310', 'x-focusqueue': '1' } })).json();
  const before = w.count('event');
  const task = await read('Finish the design doc by noon tomorrow, urgent');
  assert.equal(task.kind, 'task');
  assert.match(task.text, /^Reads as: Inbox.*Due Wed.*Urgent priority$/);
  assert.equal((await read('Kafka, Redis, consistent hashing')).kind, 'planning');
  assert.equal((await read('I have 90 minutes today. Prepare me for a backend interview')).kind, 'planning');
  assert.equal((await read('Show everything')).kind, 'command');
  assert.equal((await read('Focus on nothing I have, start with gym')).kind === 'planning', false);
  assert.deepEqual([w.count('capture'), w.count('task'), w.count('event')], [0, 0, before]);
});

test('the review count covers due and overdue reviews only', () => {
  const w = world();
  w.add('Implement heap insertion', 'DSA');
  w.current();
  w.do('done');
  assert.equal(viewFocus(w.ctx).counts.reviewsDue, 0);
  w.at('2026-12-30', '09:00');
  assert.equal(viewFocus(w.ctx).counts.reviewsDue, 1);
  w.at('2026-12-31', '09:00');
  assert.equal(viewFocus(w.ctx).counts.reviewsDue, 1);
});

test('the reading routes return the new order and today’s post', async () => {
  const w = world();
  const feed = `<rss><channel>${[1, 2, 3].map((n) => `<item><title>Post ${n}</title><link>https://blog.cloudflare.com/p${n}</link><pubDate>${new Date(Date.UTC(2026, 11, 20 + n)).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
  const api = client(w.ctx, { fetcher: async () => new Response(feed) });
  const on = await api('POST', '/api/reading/refresh', { verify: 'Cloudflare Blog' });
  assert.equal(on.body.today.article.title, 'Post 3');
  const [second, first] = on.body.latest;
  const swapped = await api('POST', `/api/articles/${first.id}/today`, { commandId: 'swap-reading-1' });
  assert.deepEqual([swapped.body.today.article.title, swapped.body.result.today], ['Post 1', true]);
  assert.deepEqual(swapped.body.latest.map((a: any) => a.title), ['Post 3', 'Post 2']);
  const next = await api('POST', `/api/articles/${second.id}/order`, { to: 'top' });
  assert.deepEqual(next.body.next.map((a: any) => a.title), ['Post 2']);
  const added = await api('POST', '/api/articles', { url: 'https://example.com/a', title: 'Mine' });
  assert.deepEqual(added.body.next.map((a: any) => a.title), ['Mine', 'Post 2']);
  assert.equal((await api('POST', '/api/articles', { url: 'https://localhost/a', title: 'x' })).status, 422);
});
