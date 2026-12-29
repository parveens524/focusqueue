/** Curated engineering reading. Feeds are untrusted data: only titles, links and dates are kept. */
import { XMLParser } from 'fast-xml-parser';
import { AppError, Ctx, hasPhrase, json, normalize, type ReadingSource } from './context.ts';
import type { Row } from './db.ts';
import { boosting } from './interviews.ts';
import { DAY, HOUR } from './time.ts';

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

/** Refreshes enabled sources, or verifies one. Failures leave cached articles alone. */
export async function refresh(ctx: Ctx, fetcher: Fetcher, opts: { verify?: string; force?: boolean } = {}) {
  const sources = ctx.settings.reading.sources;
  const targets = sources.filter((s) => (opts.verify ? s.name === opts.verify : s.enabled) && s.feedUrl);
  if (opts.verify && !targets.length) throw new AppError(422, 'no_feed', 'This source has no feed URL to check');
  const results = await Promise.all(targets.map(async (s) => {
    const last = ctx.getValue<number>(`feed:${s.feedUrl}`) ?? 0;
    if (!opts.verify && !opts.force && ctx.now() - last < CACHE_FOR) return { name: s.name, ok: true, added: 0, error: null, cached: true };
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
  if (opts.verify) {
    // Settings may have changed while the request was in flight.
    const reading = ctx.settings.reading;
    const r = results[0]!;
    reading.sources = reading.sources.map((s) => (s.name !== opts.verify ? s
      : { ...s, enabled: r.ok, verifiedAt: r.ok ? ctx.now() : null, note: r.ok ? '' : `Check failed: ${r.error}` }));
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

/** Best unread match for approved topics, or null. An empty slot beats unrelated filler. */
export function pickArticle(ctx: Ctx): (Row & { topic: string }) | null {
  const { topics, sources } = ctx.settings.reading;
  const enabled = new Set(sources.filter((s) => s.enabled).map((s) => s.name));
  const interview = boosting(ctx).flatMap((i) => i.competencies);
  const wanted = [...new Set([...interview, ...topics])];
  let best: { row: Row; topic: string; score: number } | null = null;
  for (const a of ctx.db.all("SELECT * FROM article WHERE state = 'unread' AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_url = article.url)")) {
    if (!enabled.has(a.publisher)) continue;
    const inTitle = wanted.find((t) => hasPhrase(a.title, t));
    const topic = inTitle ?? wanted.find((t) => json<string[]>(a.topics, []).some((x) => hasPhrase(x, t)));
    if (!topic) continue;
    const age = a.published_at ? (ctx.now() - a.published_at) / DAY : 3650;
    const score = (inTitle ? 1000 : 0) + (interview.includes(topic) ? 500 : 0) - Math.min(age, 400);
    if (!best || score > best.score) best = { row: a, topic, score };
  }
  return best ? { ...best.row, topic: best.topic } as Row & { topic: string } : null;
}

export const listArticles = (ctx: Ctx) => ctx.db.all('SELECT * FROM article ORDER BY state, coalesce(published_at, 0) DESC LIMIT 100')
  .map((a) => ({ id: a.id, publisher: a.publisher, title: a.title, url: a.url, publishedAt: a.published_at, fetchedAt: a.fetched_at, topics: json<string[]>(a.topics, []), state: a.state }));

export function setArticleState(ctx: Ctx, id: number, state: 'unread' | 'read' | 'dismissed'): void {
  if (!ctx.db.run('UPDATE article SET state = ? WHERE id = ?', state, id).changes) throw new AppError(404, 'article_not_found', 'Article not found');
}
