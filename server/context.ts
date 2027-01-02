import { randomUUID } from 'node:crypto';
import { Store, type Row } from './db.ts';
import { localDate } from './time.ts';

export type Priority = 'urgent' | 'high' | 'normal' | 'low';
export const PRIORITIES: Priority[] = ['urgent', 'high', 'normal', 'low'];

export type Follow =
  | { mode: 'none' }
  | { mode: 'one'; days: number }
  | { mode: 'series'; gaps: number[] };

export interface DailyTarget {
  id: string;
  label: string;
  minutes: number;
  enabled: boolean;
  kind: 'custom' | 'design' | 'reading' | 'topic';
  /** custom only: what the label actually means. Null until the user defines it. */
  definition: string | null;
  categoryId: number | null;
  /** custom and reading only: what to do each day, in order. See steps.ts for the phases. */
  steps?: string[];
  /** design only: may an empty slot create a card from the local catalog? */
  catalogApproved?: boolean;
}

export interface ReadingSource {
  name: string;
  url: string;
  feedUrl: string | null;
  enabled: boolean;
  verifiedAt: number | null;
  note: string;
  /** For blogs that mix engineering with product news: suggest only posts that match a topic. */
  topicsOnly?: boolean;
}

export interface Settings {
  zone: string;
  morningTime: string;
  autoSelect: boolean;
  cardCap: number;
  /** How deep topic plans go. Sent to Claude with a planning request. */
  level: string;
  interviewBuffer: number;
  follow: Follow;
  setupDone: boolean;
  ai: { enabled: boolean; model: string; redact: string[]; retainInput: boolean };
  backup: { daily: boolean; keep: number };
  daily: DailyTarget[];
  reading: { topics: string[]; sources: ReadingSource[] };
}

const feed = (name: string, url: string, feedUrl: string, topicsOnly = false): ReadingSource => ({ name, url, feedUrl, enabled: false, verifiedAt: null, note: '', topicsOnly });
const byHand = (name: string, url: string, note: string): ReadingSource => ({ name, url, feedUrl: null, enabled: false, verifiedAt: null, note });

export const DEFAULT_SETTINGS: Settings = {
  zone: 'Asia/Kolkata',
  morningTime: '07:00',
  autoSelect: true,
  cardCap: 30,
  level: 'Principal Engineer',
  interviewBuffer: 30,
  follow: { mode: 'one', days: 1 },
  setupDone: false,
  ai: { enabled: false, model: 'claude-opus-5-6', redact: [], retainInput: true },
  backup: { daily: true, keep: 7 },
  daily: [
    { id: 'rds', label: 'RDS', minutes: 15, enabled: true, kind: 'custom', definition: null, categoryId: null },
    { id: 'dsa', label: 'DSA problem', minutes: 45, enabled: true, kind: 'custom', definition: 'replace this with today’s problem', categoryId: null,
      steps: ['Start: Go to https://www.geeksforgeeks.org/problem-of-the-day?utm_source=practice_header&utm_medium=practice', 'Start: Read the problem and its examples',
        'Work out the approach', 'Write the code in the GeeksforGeeks editor', 'Run the examples', 'Submit it',
        'Finish: Open the terminal and go to your practice folder', 'Finish: Run `claude`', 'Finish: Share the code and a description of it', 'Finish: Raise a PR to GitHub'] },
    { id: 'design', label: 'System design', minutes: 30, enabled: true, kind: 'design', definition: null, categoryId: null, catalogApproved: false },
    { id: 'topics', label: 'Topic study', minutes: 30, enabled: true, kind: 'topic', definition: null, categoryId: null },
    { id: 'reading', label: 'Engineering reading', minutes: 15, enabled: true, kind: 'reading', definition: null, categoryId: null,
      steps: ['Start: Open the article and choose what to read', 'Read it', 'Finish: Write one takeaway in Notes'] },
  ],
  reading: {
    topics: ['reliability', 'distributed systems', 'databases', 'scaling', 'architecture', 'infrastructure', 'performance', 'latency', 'migration', 'traffic'],
    sources: [
      feed('AWS Architecture Blog', 'https://aws.amazon.com/blogs/architecture/', 'https://aws.amazon.com/blogs/architecture/feed/'),
      { name: 'Netflix TechBlog', url: 'https://netflixtechblog.com/', feedUrl: 'https://netflixtechblog.com/feed', enabled: false, verifiedAt: null, note: '' },
      { name: 'Cloudflare Blog', url: 'https://blog.cloudflare.com/', feedUrl: 'https://blog.cloudflare.com/rss/', enabled: false, verifiedAt: null, note: '' },
      { name: 'Stripe Engineering', url: 'https://stripe.com/blog/engineering', feedUrl: 'https://stripe.com/blog/feed.rss', enabled: false, verifiedAt: null, note: '', topicsOnly: true },
      feed('Discord Engineering', 'https://discord.com/category/engineering', 'https://discord.com/blog/rss.xml', true),
      feed('Marc Brooker', 'https://brooker.co.za/blog/', 'https://brooker.co.za/blog/rss.xml'),
      feed('Martin Fowler', 'https://martinfowler.com/', 'https://martinfowler.com/feed.atom'),
      feed('The Burning Monk', 'https://theburningmonk.com/', 'https://theburningmonk.com/feed/'),
      feed('Martin Kleppmann', 'https://martin.kleppmann.com/', 'https://martin.kleppmann.com/feed.rss'),
      feed('Simon Willison', 'https://simonwillison.net/', 'https://simonwillison.net/atom/entries/'),
      feed('Charity Majors', 'https://charity.wtf/', 'https://charity.wtf/feed'),
      feed('Irrational Exuberance', 'https://lethain.com/', 'https://lethain.com/feeds.xml'),
      feed('The Pragmatic Engineer', 'https://www.pragmaticengineer.com/', 'https://blog.pragmaticengineer.com/rss/'),
      feed('ByteByteGo', 'https://blog.bytebytego.com/', 'https://blog.bytebytego.com/feed'),
      { name: 'Uber Engineering', url: 'https://www.uber.com/blog/engineering/', feedUrl: null, enabled: false, verifiedAt: null, note: 'Refuses automated requests (HTTP 406 when checked). Open it by hand.' },
      { name: 'AWS Builders’ Library', url: 'https://aws.amazon.com/builders-library/', feedUrl: null, enabled: false, verifiedAt: null, note: 'No public feed found when checked. Open it by hand, or add a feed URL.' },
      byHand('Anthropic Engineering', 'https://www.anthropic.com/engineering', 'No public feed found when checked. Add a post by its link.'),
      byHand('LinkedIn Engineering', 'https://www.linkedin.com/blog/engineering', 'No public feed found when checked. Add a post by its link.'),
      byHand('Hacker News', 'https://news.ycombinator.com/', 'Links to other sites, so its feed is not used. Add a post by its link.'),
      byHand('Quastor', 'https://quastor.beehiiv.com/', 'No new posts since February 2025 when checked.'),
      byHand('Engineering blogs directory', 'https://github.com/kilimchoi/engineering-blogs', 'A list of blogs, for finding more sources.'),
    ],
  },
};

/** Expected failures. `code` is stable for clients; `details` carries what they need to recover. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class Ctx {
  readonly db: Store;
  readonly backupDir: string | null;
  private readonly clock: () => number;
  private commandId: string | null = null;
  private eventPosition = 0;

  constructor(db: Store, opts: { clock?: () => number; backupDir?: string | null } = {}) {
    this.db = db;
    this.clock = opts.clock ?? Date.now;
    this.backupDir = opts.backupDir ?? null;
  }

  now(): number {
    return this.clock();
  }

  get settings(): Settings {
    const s = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>;
    for (const r of this.db.all<{ key: string; value: string }>('SELECT key, value FROM setting')) {
      if (r.key in s) s[r.key] = JSON.parse(r.value);
    }
    const out = s as unknown as Settings;
    // Targets, steps and blogs added by a newer version join the saved list.
    for (const t of out.daily) t.steps ??= structuredClone(DEFAULT_SETTINGS.daily.find((d) => d.id === t.id)?.steps ?? []);
    out.daily.push(...structuredClone(DEFAULT_SETTINGS.daily.filter((d) => !out.daily.some((t) => t.id === d.id))));
    const known = structuredClone(DEFAULT_SETTINGS.reading.sources);
    for (const x of out.reading.sources) x.topicsOnly ??= known.find((k) => k.name === x.name)?.topicsOnly ?? false;
    out.reading.sources.push(...known.filter((k) => !out.reading.sources.some((x) => x.name === k.name)));
    return out;
  }

  saveSettings(patch: Partial<Settings>): void {
    for (const [k, v] of Object.entries(patch)) this.setValue(k, v);
  }

  setValue(key: string, value: unknown): void {
    this.db.run('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  getValue<T>(key: string): T | undefined {
    const r = this.db.get<{ value: string }>('SELECT value FROM setting WHERE key = ?', key);
    return r ? (JSON.parse(r.value) as T) : undefined;
  }

  get zone(): string {
    return this.getValue<string>('zone') ?? DEFAULT_SETTINGS.zone;
  }

  today(): string {
    return localDate(this.now(), this.zone);
  }

  /**
   * Runs a write once per command ID. A retry with the same ID returns the
   * stored outcome, so double submits can never apply twice.
   */
  command<T>(id: string | undefined, kind: string, fn: () => T): T {
    const commandId = id ?? randomUUID();
    return this.db.tx(() => {
      const seen = this.db.get<{ kind: string; result: string }>('SELECT kind, result FROM command WHERE id = ?', commandId);
      if (seen) {
        if (seen.kind !== kind) throw new AppError(409, 'command_reused', `Command ID was already used for ${seen.kind}`);
        return JSON.parse(seen.result) as T;
      }
      const outer = this.commandId;
      const outerPosition = this.eventPosition;
      this.commandId = commandId;
      this.eventPosition = 0;
      try {
        const result = fn();
        this.db.run('INSERT INTO command (id, kind, result, created_at) VALUES (?, ?, ?, ?)', commandId, kind, JSON.stringify(result ?? null), this.now());
        return result;
      } finally {
        this.commandId = outer;
        this.eventPosition = outerPosition;
      }
    });
  }

  event(taskId: number | null, action: string, snapshot: Row = {}, at = this.now(), date?: string): number {
    const zone = this.zone;
    return this.db.insert('event', {
      command_id: this.commandId, position: this.commandId ? this.eventPosition++ : 0,
      task_id: taskId, action, at, local_date: date ?? localDate(at, zone), zone, snapshot: JSON.stringify(snapshot),
    });
  }
}

export const json = <T>(value: unknown, fallback: T): T =>
  typeof value === 'string' && value ? (JSON.parse(value) as T) : fallback;

export const normalize = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Whole-phrase match on normalized text, so "go" does not match "goal". */
export function hasPhrase(haystack: string, phrase: string): boolean {
  const p = normalize(phrase);
  return p !== '' && ` ${normalize(haystack)} `.includes(` ${p} `);
}
