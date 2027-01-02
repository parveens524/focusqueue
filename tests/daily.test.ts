import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crunchPlan, defineTarget, queueArticle, readToday, viewReading, reconcileDaily, viewDaily } from '../server/daily.ts';
import { moveTasks, viewFocus } from '../server/focus.ts';
import { saveInterview } from '../server/interviews.ts';
import { addArticle, orderArticle, parseFeed, pickArticle, readingList, refresh, setArticleState, checkSource, type Fetcher } from '../server/reading.ts';
import { rank } from '../server/selection.ts';
import { patchTask } from '../server/tasks.ts';
import { ist, world, type World } from './helpers.ts';

const order = (w: World) => rank(w.ctx).eligible.map((r) => r.task.title);
const slot = (w: World, id: string) => { reconcileDaily(w.ctx); return viewDaily(w.ctx).slots.find((s) => s.id === id)!; };
const only = (w: World, ...ids: string[]) => w.ctx.saveSettings({ daily: w.ctx.settings.daily.map((t) => ({ ...t, enabled: ids.includes(t.id) })) });

test('T29 scheduling, moving and canceling a round', () => {
  const w = world();
  w.add('Current work', 'Gym', { priority: 'urgent' });
  w.current();
  w.add('Read an unrelated memo', 'Architecture', { priority: 'high' });
  w.add('Implement heap insertion', 'DSA', { estimate: 25 });
  const race = w.add('Review the last-room race', 'System design', { estimate: 20, tags: ['booking'], priority: 'low' });
  const ordinary = ['Read an unrelated memo', 'Implement heap insertion', 'Review the last-room race'];
  assert.deepEqual(order(w), ordinary);

  const i = saveInterview(w.ctx, null, { company: 'Acme', round: 'System design', startAt: ist('2026-12-30', '09:00'), competencies: ['concurrency', 'booking'] });
  assert.equal(order(w)[0], 'Review the last-room race');
  assert.match(rank(w.ctx).eligible[0]!.reason, /System design at Acme in 23 hours, matches booking/);
  assert.equal(w.current(), 'Current work', 'active work survives');

  saveInterview(w.ctx, i.id, { round: 'JavaScript coding', competencies: ['heap'] });
  assert.equal(order(w)[0], 'Implement heap insertion');
  saveInterview(w.ctx, i.id, { startAt: ist('2027-01-20', '09:00') });
  assert.deepEqual(order(w), ordinary);
  saveInterview(w.ctx, i.id, { startAt: ist('2026-12-30', '09:00'), status: 'canceled' });
  assert.deepEqual(order(w), ordinary);
  assert.equal(w.ctx.db.get('SELECT priority FROM task WHERE id = ?', race)!.priority, 'low');
});

test('interview windows: hard deadlines first, exclusions win, no boost after the start', () => {
  const w = world();
  w.add('Submit the report', 'Architecture', { dueAt: ist('2026-12-29', '11:30') });
  w.add('Trace the booking race', 'System design', { estimate: 20 });
  w.add('Trace booking payments', 'System design', { estimate: 20, priority: 'urgent' });
  w.add('Gym session', 'Gym', { priority: 'high' });
  w.do('end_day');
  const i = saveInterview(w.ctx, null, { company: 'Acme', startAt: ist('2026-12-31', '10:00'), competencies: ['booking'], exclusions: ['payments'] });
  assert.deepEqual(order(w), ['Submit the report', 'Trace the booking race', 'Trace booking payments', 'Gym session']);
  // Four to seven days out it only breaks ties inside a deadline band.
  saveInterview(w.ctx, i.id, { startAt: ist('2027-01-03', '10:00') });
  w.add('Pay the bill', 'Gym', { dueAt: ist('2026-12-29', '20:00') });
  assert.deepEqual(order(w).slice(0, 3), ['Submit the report', 'Pay the bill', 'Trace the booking race']);
  saveInterview(w.ctx, i.id, { startAt: ist('2026-12-29', '09:59') });
  assert.equal(rank(w.ctx).eligible.some((r) => r.interview), false);
});

test('a prerequisite of matching work is boosted with it', () => {
  const w = world();
  const setup = w.add('Set up the diagram tool', 'Architecture', { priority: 'low' });
  const design = w.add('Draw the booking race', 'System design');
  w.ctx.db.run('INSERT INTO dependency VALUES (?, ?)', design, setup);
  w.add('Gym session', 'Gym', { priority: 'high' });
  w.do('end_day');
  saveInterview(w.ctx, null, { company: 'Acme', startAt: ist('2026-12-31', '10:00'), competencies: ['booking'] });
  assert.equal(order(w)[0], 'Set up the diagram tool');
});

test('T33 with 20 minutes before the buffer, only a fitting exercise is chosen', () => {
  const w = world();
  saveInterview(w.ctx, null, { company: 'Acme', round: 'Design', startAt: ist('2026-12-29', '10:50'), competencies: ['booking'] });
  w.add('Draw the whole booking system', 'System design', { estimate: 30 });
  w.add('Recall the booking race', 'System design', { estimate: 15 });
  w.add('Gym session', 'Gym', { estimate: 10, priority: 'high' });
  assert.equal(w.current(), 'Recall the booking race');
  const c = crunchPlan(w.ctx)!;
  assert.equal(c.minutes, 20);
  assert.deepEqual(c.fits.map((t) => t.title), ['Recall the booking race']);
  assert.match(c.deferred[0]!.reason, /Needs 30 minutes, 5 left before the 30-minute buffer/);
});

test('T30 reconciling twice after a design review keeps one satisfied slot', () => {
  const w = world();
  only(w, 'design');
  w.add('Draw the booking race', 'System design');
  w.current();
  w.do('done');
  w.at('2026-12-30', '09:00');
  assert.equal(w.current(), 'Review: Draw the booking race');
  w.do('done', { outcome: 'recalled' });
  assert.equal(slot(w, 'design').status, 'done');
  assert.equal(slot(w, 'design').status, 'done');
  assert.equal(w.count("daily_slot WHERE local_date = '2026-12-30'"), 1);
  assert.equal(w.count('task'), 3);
  w.do('reopen', {}, viewDaily(w.ctx).slots[0]!.taskId!);
  assert.notEqual(slot(w, 'design').status, 'done', 'undoing the review reopens the slot');
});

test('T34 RDS without a definition asks, and never guesses', () => {
  const w = world();
  only(w, 'rds');
  const s = slot(w, 'rds');
  assert.deepEqual([s.label, s.status, s.taskId], ['RDS', 'needs_definition', null]);
  assert.equal(w.count('task'), 0);
  defineTarget(w.ctx, 'rds', { definition: 'review yesterday’s notes' });
  assert.equal(w.current(), 'RDS: review yesterday’s notes');
  w.at('2026-12-30', '09:00');
  assert.equal(slot(w, 'rds').status, 'planned');
  assert.equal(w.count('task'), 1, 'unfinished work rolls forward');
  assert.equal(w.ctx.db.get("SELECT status FROM daily_slot WHERE local_date = '2026-12-29'")!.status, 'missed');
});

test('one DSA task is created each day, and a renamed one still counts', () => {
  const w = world();
  only(w, 'dsa');
  const first = slot(w, 'dsa');
  assert.equal(first.status, 'planned');
  assert.equal(slot(w, 'dsa').taskId, first.taskId);
  assert.equal(w.count('task'), 1, 'one task, however often it is checked');
  const task = w.ctx.db.get('SELECT title, category_id FROM task WHERE id = ?', first.taskId!)!;
  assert.deepEqual([task.title, task.category_id], ['DSA problem: replace this with today’s problem', w.cat('DSA')]);

  patchTask(w.ctx, first.taskId!, w.ctx.db.get('SELECT revision FROM task WHERE id = ?', first.taskId!)!.revision, { title: 'Solve Two Sum' });
  assert.equal(w.current(), 'Solve Two Sum');
  w.do('done');
  assert.equal(slot(w, 'dsa').status, 'done');
  assert.equal(w.count('task'), 1, 'finishing it does not add another today');

  w.at('2026-12-30', '09:00');
  assert.notEqual(slot(w, 'dsa').taskId, first.taskId);
  w.at('2026-12-31', '09:00');
  slot(w, 'dsa');
  assert.equal(w.count('task'), 2, 'an unfinished one rolls forward');

  w.do('cancel', {}, slot(w, 'dsa').taskId!);
  assert.equal(slot(w, 'dsa').status, 'deferred');
  assert.equal(w.count('task'), 2, 'canceling it does not add a replacement the same day');
  w.at('2027-01-01', '09:00');
  assert.equal(slot(w, 'dsa').status, 'planned');
  assert.equal(w.count('task'), 3);
});

test('an empty design slot uses the catalog only with approval', () => {
  const w = world();
  only(w, 'design');
  assert.equal(slot(w, 'design').status, 'empty');
  assert.equal(w.count('task'), 0);
  defineTarget(w.ctx, 'design', { catalogApproved: true });
  assert.equal(slot(w, 'design').status, 'planned');
  assert.equal(w.count('task'), 2);
  w.current();
  w.do('done');
  w.at('2026-12-30', '09:00');
  assert.equal(slot(w, 'design').title, 'Trace two riders competing for one Uber driver', 'continues the exercise');
});

const FEED = `<?xml version="1.0"?><rss><channel>
  <item><title>Retries &amp; reliability at the edge</title><link>https://blog.cloudflare.com/retries/?utm=1#x</link><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><category>Reliability</category></item>
  <item><title>Our office party</title><link>https://blog.cloudflare.com/party/</link></item>
  <item><title>Reliability elsewhere</title><link>https://evil.example/x</link></item>
  <item><title>Reliability script</title><link>javascript:alert(1)</link></item>
</channel></rss>`;
const serve = (body: string, status = 200, headers = {}): Fetcher => async () => new Response(status >= 300 ? null : body, { status, headers });

/** Suggests only posts that match a topic, for one blog. */
const topicsOnly = (w: World, name: string) => {
  const reading = w.ctx.settings.reading;
  reading.sources.find((s) => s.name === name)!.topicsOnly = true;
  w.ctx.saveSettings({ reading });
};

test('T31 reading uses a relevant cached article, or leaves the slot empty', async () => {
  const w = world();
  topicsOnly(w, 'Cloudflare Blog');
  only(w, 'reading');
  assert.equal(slot(w, 'reading').reason, 'No matching article');
  const [r] = await refresh(w.ctx, serve(FEED), { verify: 'Cloudflare Blog' });
  assert.deepEqual([r!.ok, r!.added], [true, 2]);
  const s = slot(w, 'reading');
  assert.equal(s.title, 'Read “Retries & reliability at the edge”');
  assert.equal(w.ctx.db.get('SELECT source_url FROM task WHERE id = ?', s.taskId!)!.source_url, 'https://blog.cloudflare.com/retries/');
  w.current();
  w.do('done');
  assert.equal(slot(w, 'reading').status, 'done');
  assert.equal(w.ctx.db.get("SELECT state FROM article WHERE url LIKE '%retries%'")!.state, 'read');
  w.at('2026-12-30', '09:00');
  const [failed] = await refresh(w.ctx, serve('', 503), { force: true });
  assert.equal(failed!.error, 'HTTP 503');
  assert.equal(slot(w, 'reading').status, 'empty', 'only the unrelated post is left');
});

test('reading waits first during an interview crunch', async () => {
  const w = world();
  only(w, 'reading');
  await refresh(w.ctx, serve(FEED), { verify: 'Cloudflare Blog' });
  saveInterview(w.ctx, null, { company: 'Acme', round: 'Design round', startAt: ist('2026-12-29', '20:00'), competencies: ['booking'] });
  const s = slot(w, 'reading');
  assert.equal(s.status, 'deferred');
  assert.match(s.reason!, /Design round at Acme is close/);
});

test('feeds: cross-site redirects, junk and private addresses are refused', async () => {
  const w = world();
  const source = w.ctx.settings.reading.sources.find((s) => s.name === 'Cloudflare Blog')!;
  const [r] = await refresh(w.ctx, serve('', 302, { location: 'http://169.254.169.254/' }), { verify: source.name });
  assert.equal(r!.error, 'redirected to a different site');
  assert.throws(() => parseFeed('<html></html>', source), /not an RSS/);
  assert.throws(() => checkSource({ ...source, url: 'https://127.0.0.1/', feedUrl: null }), /public https/);
  assert.throws(() => checkSource({ ...source, feedUrl: 'https://other.example/feed' }), /same site/);
  assert.equal(pickArticle(w.ctx), null);
  const atom = parseFeed('<feed><entry><title>A &lt;b&gt;bold&lt;/b&gt; claim</title><link rel="self" href="https://blog.cloudflare.com/self"/><link rel="alternate" href="https://blog.cloudflare.com/a"/></entry></feed>', source);
  assert.deepEqual([atom[0]!.title, atom[0]!.url], ['A bold claim', 'https://blog.cloudflare.com/a']);
});

test('dismissed articles never come back', async () => {
  const w = world();
  topicsOnly(w, 'Cloudflare Blog');
  await refresh(w.ctx, serve(FEED), { verify: 'Cloudflare Blog' });
  setArticleState(w.ctx, pickArticle(w.ctx)!.id, 'dismissed');
  await refresh(w.ctx, serve(FEED), { force: true });
  assert.equal(pickArticle(w.ctx), null);
  assert.ok(viewFocus(w.ctx));
});

const post = (n: number, day: number) => `<item><title>Post ${n}</title><link>http://blog.cloudflare.com/p${n}</link><pubDate>${new Date(Date.UTC(2026, 11, day)).toUTCString()}</pubDate></item>`;
const posts = (...days: number[]) => `<rss><channel>${days.map((d, n) => post(n + 1, d)).join('')}</channel></rss>`;
const titles = (w: World) => { const l = readingList(w.ctx); return [l.next.map((a) => a.title), l.latest.map((a) => a.title)]; };
const idOf = (w: World, title: string): number => w.ctx.db.get('SELECT id FROM article WHERE title = ?', title)!.id;

test('reading: newest first, and the order the user sets wins', async () => {
  const w = world();
  only(w, 'reading');
  await refresh(w.ctx, serve(posts(20, 24, 22, 10)), { verify: 'Cloudflare Blog' });
  assert.deepEqual(titles(w), [[], ['Post 2', 'Post 3', 'Post 1', 'Post 4']]);
  assert.equal(slot(w, 'reading').title, 'Read “Post 2”');

  orderArticle(w.ctx, idOf(w, 'Post 4'), 'top');
  orderArticle(w.ctx, idOf(w, 'Post 1'), 'top');
  orderArticle(w.ctx, idOf(w, 'Post 1'), 'down');
  assert.deepEqual(titles(w), [['Post 4', 'Post 1'], ['Post 3']]);
  assert.throws(() => orderArticle(w.ctx, idOf(w, 'Post 3'), 'up'), /Up next first/);
  assert.throws(() => orderArticle(w.ctx, idOf(w, 'Post 2'), 'top'), /already in your queue/);
  assert.equal(slot(w, 'reading').title, 'Read “Post 2”', 'today keeps its post');

  w.current();
  w.do('done');
  assert.equal(slot(w, 'reading').status, 'done', 'one a day');
  w.at('2026-12-30', '09:00');
  assert.equal(slot(w, 'reading').title, 'Read “Post 4”');
  orderArticle(w.ctx, idOf(w, 'Post 1'), 'remove');
  assert.deepEqual(titles(w), [[], ['Post 3', 'Post 1']]);
});

test('reading: today’s post can be swapped until it is started', async () => {
  const w = world();
  only(w, 'reading');
  await refresh(w.ctx, serve(posts(20, 24, 22)), { verify: 'Cloudflare Blog' });
  const task = slot(w, 'reading').taskId;
  assert.deepEqual(readToday(w.ctx, idOf(w, 'Post 1')), { today: true, replaced: idOf(w, 'Post 2') });
  const s = slot(w, 'reading');
  assert.equal(s.title, 'Read “Post 1”');
  assert.equal(w.ctx.db.get('SELECT shelved FROM task WHERE id = ?', task!)!.shelved, 1);
  assert.deepEqual(titles(w), [[], ['Post 2', 'Post 3']], 'the replaced post is back in its place');
  w.current();
  w.do('start');
  assert.throws(() => readToday(w.ctx, idOf(w, 'Post 3')), /already started “Post 1”/);
  w.do('done');
  assert.equal(readToday(w.ctx, idOf(w, 'Post 3')).today, false, 'the day is done, so it comes next');
  assert.deepEqual(titles(w), [['Post 3'], ['Post 2']]);
});

test('reading: a post added by link goes first and is never fetched', () => {
  const w = world();
  const a = addArticle(w.ctx, { url: 'https://www.anthropic.com/engineering/some-post#top', title: ' Some  post ' });
  assert.deepEqual([a.title, a.publisher, a.url], ['Some post', 'Anthropic Engineering', 'https://www.anthropic.com/engineering/some-post']);
  assert.equal(pickArticle(w.ctx)!.id, a.id);
  assert.equal(addArticle(w.ctx, { url: a.url, title: 'Again' }).id, a.id);
  assert.throws(() => addArticle(w.ctx, { url: 'http://127.0.0.1/x', title: 'x' }), /public https/);
  assert.throws(() => addArticle(w.ctx, { url: 'javascript:alert(1)', title: 'x' }), /public https/);
});

test('reading: checking every blog keeps a working one on through a bad connection', async () => {
  const w = world();
  await refresh(w.ctx, serve(posts(20)), { verify: 'Cloudflare Blog' });
  await refresh(w.ctx, serve('', 503), { verifyAll: true });
  const on = w.ctx.settings.reading.sources.filter((s) => s.enabled);
  assert.deepEqual(on.map((s) => [s.name, s.note]), [['Cloudflare Blog', 'Last check failed: HTTP 503']]);
});

test('reading: blogs added by a newer version join a saved list', () => {
  const w = world();
  const { topics, sources } = w.ctx.settings.reading;
  const { topicsOnly: _, ...stripe } = sources.find((s) => s.name === 'Stripe Engineering')!;
  w.ctx.saveSettings({ reading: { topics, sources: [{ ...stripe, enabled: true }] } });
  const now = w.ctx.settings.reading.sources;
  assert.equal(now.length, sources.length);
  assert.deepEqual([now[0]!.name, now[0]!.enabled, now[0]!.topicsOnly], ['Stripe Engineering', true, true]);
});

test('reading: posts live in their own category and can be queued and put back', async () => {
  const w = world();
  only(w, 'reading');
  await refresh(w.ctx, serve(posts(20, 24, 22)), { verify: 'Cloudflare Blog' });
  const first = slot(w, 'reading').taskId!;
  const category = () => w.ctx.db.get('SELECT c.name FROM task t JOIN category c ON c.id = t.category_id WHERE t.id = ?', first)!.name;
  assert.equal(category(), 'Inbox', 'nothing is added before setup');
  w.ctx.saveSettings({ setupDone: true });
  reconcileDaily(w.ctx);
  reconcileDaily(w.ctx);
  assert.equal(category(), 'Engineering blogs', 'an open post moves along');
  assert.equal(w.count("category WHERE name = 'Engineering blogs'"), 1);

  const { taskId } = queueArticle(w.ctx, idOf(w, 'Post 1'), 'queue-1');
  assert.equal(queueArticle(w.ctx, idOf(w, 'Post 1'), 'queue-1').taskId, taskId, 'a retry adds nothing');
  assert.deepEqual(viewReading(w.ctx).queued.map((a) => a.title), ['Post 1']);
  assert.ok(order(w).concat(w.current()!).includes('Read “Post 1”'));
  assert.deepEqual(titles(w), [[], ['Post 3']]);

  moveTasks(w.ctx, { taskIds: [taskId], to: 'category' });
  assert.deepEqual(titles(w), [[], ['Post 3', 'Post 1']], 'it waits in the list again');
  assert.equal(queueArticle(w.ctx, idOf(w, 'Post 1')).taskId, taskId, 'and keeps its task');
  assert.equal(slot(w, 'reading').taskId, first, 'the daily post is unchanged');

  w.do('choose', { confirm: true }, first);
  w.do('done');
  assert.equal(slot(w, 'reading').status, 'done');
  w.at('2026-12-30', '09:00');
  assert.equal(slot(w, 'reading').taskId, taskId, 'a queued post is the next daily one');
});
