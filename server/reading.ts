/** Curated engineering reading. Feeds are untrusted data: only titles, links and dates are kept. */
import { XMLParser } from 'fast-xml-parser';
import { AppError, Ctx, hasPhrase, json, normalize, type ReadingSource } from './context.ts';
import type { Row } from './db.ts';
import { boosting } from './interviews.ts';
import { HOUR } from './time.ts';

export type Fetcher = (url: string, init: { signal: AbortSignal; redirect: 'manual'; headers: Record<string, string> }) => Promise<Response>;

const MAX_BYTES = 5_000_000;
const TIMEOUT = 15_000;
const CACHE_FOR = 6 * HOUR;
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', processEntities: true, htmlEntities: true });

const site = (url: string) => new URL(url).hostname.replace(/^www\./, '');
const sameSite = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

export function checkSource(s: ReadingSource): void {
  for (const u of [s.url, ...(s.feedUrl ? [s.feedUrl] : [])]) {
    let parsed: URL;
    try { parsed = new URL(u); } catch { throw new AppError(422, 'bad_url', `${u} is not a valid address`); }
    const host = parsed.hostname;
    if (parsed.protocol !== 'https:' || parsed.username || !host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || /\.(local|internal|localhost)$/.test(host)) {
      throw new AppError(422, 'bad_url', 'Sources must be public https addresses');
    }
  }
  if (s.feedUrl && !sameSite(site(s.feedUrl), site(s.url))) throw new AppError(422, 'bad_url', 'The feed must be on the same site as the source');
}

async function fetchFeed(source: ReadingSource, fetcher: Fetcher): Promise<string> {
  let url = source.feedUrl!;
  const signal = AbortSignal.timeout(TIMEOUT);
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetcher(url, { signal, redirect: 'manual', headers: { 'user-agent': 'FocusQueue/0.1 (personal feed reader)', accept: 'application/rss+xml, application/atom+xml, text/xml;q=0.9' } });
    if (res.status >= 300 && res.status < 400) {
      const next = new URL(res.headers.get('location') ?? '', url);
      if (next.protocol !== 'https:' || !sameSite(site(next.href), site(source.url))) throw new Error('redirected to a different site');
      url = next.href;
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new Error('feed is too large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('too many redirects');
}

const list = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const str = (v: any): string => (v === undefined || v === null ? '' : typeof v === 'object' ? str(v['#text']) : String(v)).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

export interface Entry { title: string; url: string; publishedAt: number | null; topics: string[] }

export function parseFeed(body: string, source: ReadingSource): Entry[] {
  const doc = xml.parse(body);
  const rss = list(doc.rss?.channel?.item);
  const atom = list(doc.feed?.entry);
  if (!doc.rss?.channel && !doc.feed) throw new Error('not an RSS or Atom feed');
  return [...rss, ...atom].flatMap((e: any): Entry[] => {
    const link = typeof e.link === 'string' ? e.link : list<any>(e.link).find((l) => !l['@rel'] || l['@rel'] === 'alternate')?.['@href'];
    const title = str(e.title).slice(0, 300);
    try {
      const u = new URL(String(link).trim());
      // Some feeds still list http links for a site that is served over https.
      if (u.protocol === 'http:' && !u.port) u.protocol = 'https:';
      if (u.protocol !== 'https:' || !title || !sameSite(site(u.href), site(source.url))) return [];
      u.search = '';
      u.hash = '';
      const date = Date.parse(str(e.pubDate ?? e.published ?? e.updated));
      return [{ title, url: u.href, publishedAt: Number.isNaN(date) ? null : date, topics: list(e.category).map((c: any) => str(c['@term'] ?? c)).filter(Boolean).slice(0, 12) }];
    } catch {
      return [];
    }
  });
}

/** Refreshes enabled sources, or verifies one or all of them. Failures leave cached articles alone. */
export async function refresh(ctx: Ctx, fetcher: Fetcher, opts: { verify?: string; verifyAll?: boolean; force?: boolean } = {}) {
  const sources = ctx.settings.reading.sources;
  const targets = sources.filter((s) => (opts.verify ? s.name === opts.verify : opts.verifyAll || s.enabled) && s.feedUrl);
  if (opts.verify && !targets.length) throw new AppError(422, 'no_feed', 'This source has no feed URL to check');
  const results = await Promise.all(targets.map(async (s) => {
    const last = ctx.getValue<number>(`feed:${s.feedUrl}`) ?? 0;
    if (!opts.verify && !opts.verifyAll && !opts.force && ctx.now() - last < CACHE_FOR) return { name: s.name, ok: true, added: 0, error: null, cached: true };
    try {
      checkSource(s);
      const entries = parseFeed(await fetchFeed(s, fetcher), s);
      if (!entries.length) throw new Error('the feed has no usable articles');
      const added = ctx.db.tx(() => {
        ctx.setValue(`feed:${s.feedUrl}`, ctx.now());
        return entries.filter((e) => store(ctx, s, e)).length;
      });
      return { name: s.name, ok: true, added, error: null, cached: false };
    } catch (err) {
      const message = err instanceof Error ? (err.name === 'TimeoutError' ? 'timed out' : err.message) : 'unknown error';
      return { name: s.name, ok: false, added: 0, error: message, cached: false };
    }
  }));
  if (opts.verify || opts.verifyAll) {
    // Settings may have changed while the request was in flight.
    const reading = ctx.settings.reading;
    reading.sources = reading.sources.map((s) => {
      const r = results.find((x) => x.name === s.name);
      if (!r) return s;
      // Checking them all must not switch off a working source because of one bad connection.
      if (!r.ok && opts.verifyAll && s.verifiedAt) return { ...s, note: `Last check failed: ${r.error}` };
      return { ...s, enabled: r.ok, verifiedAt: r.ok ? ctx.now() : null, note: r.ok ? '' : `Check failed: ${r.error}` };
    });
    ctx.saveSettings({ reading });
  }
  return results;
}

function store(ctx: Ctx, s: ReadingSource, e: Entry): boolean {
  const norm = normalize(e.title);
  if (ctx.db.get('SELECT 1 FROM article WHERE url = ? OR norm_title = ?', e.url, norm)) return false;
  ctx.db.insert('article', { publisher: s.name, title: e.title, norm_title: norm, url: e.url, published_at: e.publishedAt, fetched_at: ctx.now(), topics: JSON.stringify(e.topics) });
  return true;
}

export interface Article { id: number; publisher: string; title: string; url: string; publishedAt: number | null; fetchedAt: number; state: 'unread' | 'read' | 'dismissed' }
const shape = (a: Row): Article => ({ id: a.id, publisher: a.publisher, title: a.title, url: a.url, publishedAt: a.published_at, fetchedAt: a.fetched_at, state: a.state });

/** Posts the user put first, in order. IDs that are read or in the queue are skipped when shown. */
const NEXT = 'readingNext';
/** A post put back in its category keeps its task, and waits again. */
const WAITING = "state = 'unread' AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_url = article.url AND NOT (t.status = 'open' AND t.shelved = 1))";

/** What to read, in order: the user's own choices, then the newest posts. `offTopic` posts are never suggested. */
export function readingList(ctx: Ctx): { next: Article[]; latest: Article[]; offTopic: Article[] } {
  const { topics, sources } = ctx.settings.reading;
  const on = new Map(sources.filter((s) => s.enabled).map((s) => [s.name, s]));
  const wanted = [...new Set([...boosting(ctx).flatMap((i) => i.competencies), ...topics])];
  const rows = ctx.db.all(`SELECT * FROM article WHERE ${WAITING} ORDER BY coalesce(published_at, 0) DESC, id`);
  const order = ctx.getValue<number[]>(NEXT) ?? [];
  const next = order.flatMap((id) => rows.find((r) => r.id === id) ?? []);
  const rest = rows.filter((r) => !order.includes(r.id) && on.has(r.publisher));
  const fits = (r: Row) => !on.get(r.publisher)!.topicsOnly || wanted.some((t) => hasPhrase(r.title, t) || json<string[]>(r.topics, []).some((x) => hasPhrase(x, t)));
  return { next: next.map(shape), latest: rest.filter(fits).map(shape), offTopic: rest.filter((r) => !fits(r)).map(shape) };
}

/** The next post to read, or null. */
export function pickArticle(ctx: Ctx): Article | null {
  const { next, latest } = readingList(ctx);
  return next[0] ?? latest[0] ?? null;
}

export function getArticle(ctx: Ctx, id: number): Article {
  const a = ctx.db.get('SELECT * FROM article WHERE id = ?', id);
  if (!a) throw new AppError(404, 'article_not_found', 'Article not found');
  return shape(a);
}

/** Read or skipped posts, newest first. */
export const pastArticles = (ctx: Ctx): Article[] => ctx.db.all("SELECT * FROM article WHERE state <> 'unread' ORDER BY coalesce(published_at, 0) DESC, id LIMIT 50").map(shape);

export type Move = 'top' | 'up' | 'down' | 'remove';

/** Puts a post first, moves it among the ones already chosen, or returns it to the newest-first list. */
export function orderArticle(ctx: Ctx, id: number, to: Move): void {
  ctx.db.tx(() => {
    const a = getArticle(ctx, id);
    if (!ctx.db.get(`SELECT 1 FROM article WHERE id = ? AND ${WAITING}`, id)) throw new AppError(409, 'article_taken', `“${a.title}” is already in your queue, read or skipped`);
    const order = readingList(ctx).next.map((x) => x.id);
    const at = order.indexOf(id);
    if (at >= 0) order.splice(at, 1);
    if (to === 'top') order.unshift(id);
    else if (to !== 'remove') {
      if (at < 0) throw new AppError(422, 'not_next', 'Put this post in Up next first');
      order.splice(Math.max(0, at + (to === 'up' ? -1 : 1)), 0, id);
    }
    ctx.setValue(NEXT, order);
  });
}

/** Adds a post by hand, for blogs without a feed. The link is stored, never fetched. */
export function addArticle(ctx: Ctx, p: { url: string; title: string }): Article {
  checkSource({ name: '', url: p.url, feedUrl: null, enabled: false, verifiedAt: null, note: '' });
  const title = p.title.replace(/\s+/g, ' ').trim();
  if (!title) throw new AppError(422, 'title_required', 'Add the title of the post');
  const u = new URL(p.url);
  u.hash = '';
  // Feeds drop the query, so the same post is recognized either way.
  const bare = new URL(u);
  bare.search = '';
  return ctx.db.tx(() => {
    const old = ctx.db.get('SELECT id FROM article WHERE url IN (?, ?)', u.href, bare.href);
    if (old && ctx.db.get('SELECT 1 FROM task WHERE source_url = (SELECT url FROM article WHERE id = ?) AND NOT (status = \'open\' AND shelved = 1)', old.id)) throw new AppError(409, 'article_taken', 'You have already read this post, or it is in your queue');
    if (old) ctx.db.run("UPDATE article SET state = 'unread' WHERE id = ?", old.id);
    const publisher = ctx.settings.reading.sources.find((s) => u.href.startsWith(s.url))?.name ?? site(u.href);
    const id = old?.id ?? ctx.db.insert('article', { publisher, title: title.slice(0, 300), norm_title: normalize(title), url: u.href, published_at: null, fetched_at: ctx.now(), topics: '[]' });
    orderArticle(ctx, id, 'top');
    return getArticle(ctx, id);
  });
}

export function setArticleState(ctx: Ctx, id: number, state: 'unread' | 'read' | 'dismissed'): void {
  if (!ctx.db.run('UPDATE article SET state = ? WHERE id = ?', state, id).changes) throw new AppError(404, 'article_not_found', 'Article not found');
}
