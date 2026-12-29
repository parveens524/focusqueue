/** Interview records and competency matching (F11). The ordering itself is in selection.ts. */
import { AppError, Ctx, hasPhrase, json } from './context.ts';
import type { Row } from './db.ts';
import { DAY, HOUR, MINUTE, isValidZone } from './time.ts';

export interface Interview {
  id: number; company: string; role: string; round: string; startAt: number | null; zone: string;
  status: 'tentative' | 'confirmed' | 'canceled' | 'done';
  competencies: string[]; exclusions: string[]; weakTopics: string[]; goalIds: number[];
  prepMinutes: number | null; jobDescription: string;
}

export function view(r: Row): Interview {
  return {
    id: r.id, company: r.company, role: r.role, round: r.round, startAt: r.start_at, zone: r.zone, status: r.status,
    competencies: json(r.competencies, []), exclusions: json(r.exclusions, []), weakTopics: json(r.weak_topics, []),
    goalIds: json(r.goal_ids, []), prepMinutes: r.prep_minutes, jobDescription: r.job_description,
  };
}

export const listInterviews = (ctx: Ctx): Interview[] =>
  ctx.db.all('SELECT * FROM interview ORDER BY start_at IS NULL, start_at, id').map(view);

/** Confirmed, dated and not started. Only these can change the order; the boost ends at the start time. */
export const boosting = (ctx: Ctx): Interview[] =>
  listInterviews(ctx).filter((i) => i.status === 'confirmed' && i.startAt && i.startAt > ctx.now() && i.startAt - ctx.now() <= 7 * DAY);

export function saveInterview(ctx: Ctx, id: number | null, p: Partial<Omit<Interview, 'id'>>): Interview {
  if (p.zone && !isValidZone(p.zone)) throw new AppError(422, 'bad_zone', `Unknown time zone: ${p.zone}`);
  const row: Row = {};
  const plain: [keyof typeof p, string][] = [['company', 'company'], ['role', 'role'], ['round', 'round'], ['startAt', 'start_at'],
    ['zone', 'zone'], ['status', 'status'], ['prepMinutes', 'prep_minutes'], ['jobDescription', 'job_description']];
  for (const [k, col] of plain) if (p[k] !== undefined) row[col] = p[k];
  const lists: [keyof typeof p, string][] = [['competencies', 'competencies'], ['exclusions', 'exclusions'], ['weakTopics', 'weak_topics'], ['goalIds', 'goal_ids']];
  for (const [k, col] of lists) if (p[k] !== undefined) row[col] = JSON.stringify(p[k]);
  if (id === null) {
    if (!p.company?.trim()) throw new AppError(422, 'company_required', 'Name the company');
    id = ctx.db.insert('interview', { zone: ctx.zone, ...row });
  } else {
    if (!ctx.db.get('SELECT 1 FROM interview WHERE id = ?', id)) throw new AppError(404, 'interview_not_found', 'Interview not found');
    ctx.db.update('interview', id, row);
  }
  return view(ctx.db.get('SELECT * FROM interview WHERE id = ?', id)!);
}

/** Common names for the seeded categories, so "coding round" finds DSA work. */
const ALIASES: Record<string, string[]> = {
  dsa: ['algorithms', 'data structures', 'coding', 'heap', 'heaps'],
  'system design': ['design', 'architecture round'],
};

export interface Matchable { title: string; description: string; tags: string; category: string; goal_id: number | null; scenario_title?: string | null }

/** Returns the competency a task matches, or null. Exclusions always win. */
export function matchInterview(i: Interview, t: Matchable): string | null {
  const text = `${t.title} ${t.scenario_title ?? ''} ${json<string[]>(t.tags, []).join(' ')} ${t.category}`;
  if (i.exclusions.some((x) => hasPhrase(`${text} ${t.description}`, x))) return null;
  const aliases = ALIASES[t.category.toLowerCase()] ?? [];
  for (const c of [...i.competencies, ...i.weakTopics]) {
    if (hasPhrase(text, c) || aliases.some((a) => hasPhrase(c, a))) return c;
  }
  // A linked goal counts only when no competencies are given, so a mixed goal cannot leak the boost.
  if (!i.competencies.length && t.goal_id !== null && i.goalIds.includes(t.goal_id)) return 'linked goal';
  return null;
}

export type Window = 'day' | 'three' | 'week';
export function windowOf(i: Interview, now: number): Window {
  const left = i.startAt! - now;
  return left <= 24 * HOUR ? 'day' : left <= 72 * HOUR ? 'three' : 'week';
}

/** Minutes usable before the interview, after the configured buffer. */
export const minutesLeft = (i: Interview, now: number, buffer: number) =>
  Math.floor((i.startAt! - now) / MINUTE) - buffer;

export const label = (i: Interview) => [i.round || 'Interview', i.company && `at ${i.company}`].filter(Boolean).join(' ');
