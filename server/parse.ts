/** Offline reading of a typed instruction. Conservative: anything unclear is flagged, never guessed. */
import { hasPhrase, normalize, type Priority } from './context.ts';
import type { Category } from './tasks.ts';
import { addDays, endOfDay, isDate, localDate, startOfDay, toInstant, weekday } from './time.ts';

export interface QuickTask {
  title: string; categoryId: number | null; priority: Priority | null; estimate: number | null;
  availableAt: number | null; dueAt: number | null; uncertain: string[];
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_RE = `(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?`;
const MONTH_RE = `(?:${MONTHS.join('|')})[a-z]*`;
const DATE_RE = `\\d{4}-\\d{2}-\\d{2}|today|tonight|tomorrow|(?:next )?${DAY_RE}|\\d{1,2}(?:st|nd|rd|th)? ${MONTH_RE}(?: \\d{4})?|${MONTH_RE} \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?`;
const TIME_RE = `noon|midnight|\\d{1,2}(?::\\d{2})?\\s?[ap]\\.?m\\b\\.?|\\d{1,2}:\\d{2}`;

const dayIndex = (s: string) => DAYS.findIndex((d) => d.startsWith(s.toLowerCase().replace(/day$/, '').slice(0, 3)));

export function parseTime(s: string): { time: string; certain: boolean } | null {
  const t = s.toLowerCase().replace(/[.\s]/g, '');
  if (t === 'noon') return { time: '12:00', certain: true };
  if (t === 'midnight') return { time: '00:00', certain: false };
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59 || h > 23 || (m[3] && (h < 1 || h > 12))) return null;
  if (m[3]) h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  return { time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`, certain: !!m[3] || !!m[2] || h > 12 };
}

function parseDate(s: string, today: string): { date: string; certain: boolean } | null {
  const t = s.toLowerCase();
  if (isDate(t)) return { date: t, certain: t >= today };
  if (t === 'today' || t === 'tonight') return { date: today, certain: true };
  if (t === 'tomorrow') return { date: addDays(today, 1), certain: true };
  const next = t.startsWith('next ');
  const day = dayIndex(t.replace('next ', ''));
  if (new RegExp(`^(?:next )?${DAY_RE}$`).test(t) && day >= 0) {
    const ahead = ((day - weekday(today) + 7) % 7) || 7;
    return { date: addDays(today, ahead), certain: !next && ahead < 7 };
  }
  const d = /\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(t);
  const mo = MONTHS.findIndex((x) => new RegExp(`\\b${x}`).test(t));
  if (!d || mo < 0) return null;
  const year = /\b(\d{4})\b/.exec(t)?.[1];
  const make = (y: number) => `${y}-${String(mo + 1).padStart(2, '0')}-${d[1]!.padStart(2, '0')}`;
  let date = make(Number(year ?? today.slice(0, 4)));
  if (!year && date < today) date = make(Number(today.slice(0, 4)) + 1);
  return isDate(date) ? { date, certain: date >= today } : null;
}

export function parseMinutes(text: string): number | null {
  if (/\bhalf an hour\b/i.test(text)) return 30;
  const words: Record<string, number> = { an: 1, a: 1, one: 1, two: 2, three: 3, four: 4 };
  const m = /\b(\d+(?:\.\d+)?|an?|one|two|three|four)[\s-]?(min(?:ute)?s?|h(?:ou)?rs?|h)\b/i.exec(text);
  if (!m) return null;
  const n = words[m[1]!.toLowerCase()] ?? Number(m[1]);
  return Math.round(n * (/^h/i.test(m[2]!) ? 60 : 1)) || null;
}

/** Only exact category names or an explicit #tag. Anything else goes to Inbox. */
export function guessCategory(text: string, cats: Category[]): number | null {
  const live = cats.filter((c) => !c.archived && c.area !== 'Inbox');
  const tag = /#([\p{L}\p{N}-]+)/u.exec(text)?.[1];
  if (tag) {
    const wanted = normalize(tag);
    const hit = live.find((c) => normalize(c.name) === wanted);
    if (hit) return hit.id;
  }
  const hits = live.filter((c) => hasPhrase(text, c.name));
  return hits.length === 1 ? hits[0]!.id : null;
}

export function parseQuick(input: string, now: number, zone: string, cats: Category[]): QuickTask {
  const today = localDate(now, zone);
  const uncertain: string[] = [];
  let rest = ` ${input.trim()} `;

  let priority: Priority | null = null;
  rest = rest.replace(/[,;]?\s*\b(urgent|asap|(?:high|normal|low)[- ]priority)\b/i, (_, w: string) => {
    const k = w.toLowerCase();
    priority = k === 'asap' || k === 'urgent' ? 'urgent' : (k.split(/[- ]/)[0] as Priority);
    return ' ';
  });

  let estimate: number | null = null;
  rest = rest.replace(/\bfor (half an hour|(?:\d+(?:\.\d+)?|an?|one|two|three|four)[\s-]?(?:min(?:ute)?s?|h(?:ou)?rs?|h))\b/i, (_, d: string) => {
    estimate = parseMinutes(d);
    return ' ';
  });

  const found = { by: { date: null as string | null, time: null as string | null }, at: { date: null as string | null, time: null as string | null } };
  let last = 'at' as 'by' | 'at';
  let lastEnd = -1;
  const token = new RegExp(`(?:\\b(by|before|due(?: by| on| at)?|at|on|from)\\s+)?\\b(${DATE_RE}|${TIME_RE})(?=\\W)`, 'gi');
  const cut: [number, number][] = [];
  for (const m of rest.matchAll(token)) {
    const prep = m[1]?.toLowerCase();
    // Without its own preposition, a token right after another belongs to it: "by noon tomorrow".
    const adjacent = lastEnd >= 0 && /^[\s,]*$/.test(rest.slice(lastEnd, m.index));
    const kind: 'by' | 'at' = prep ? (/^(by|before|due)/.test(prep) ? 'by' : adjacent && last === 'by' ? 'by' : 'at') : adjacent ? last : 'at';
    const date = parseDate(m[2]!, today);
    const time = date ? null : parseTime(m[2]!);
    if (!date && !time) continue;
    if (date) {
      found[kind].date = date.date;
      if (!date.certain) uncertain.push(`Is “${m[2]}” ${date.date}?`);
      if (m[2]!.toLowerCase() === 'tonight') uncertain.push('What time tonight?');
    } else {
      found[kind].time = time!.time;
      if (!time!.certain) uncertain.push(`Is “${m[2]}” ${time!.time}?`);
    }
    last = kind;
    lastEnd = m.index + m[0].length;
    cut.push([m.index, lastEnd]);
  }
  for (const [a, b] of cut.reverse()) rest = `${rest.slice(0, a)} ${rest.slice(b)}`;
  // "at 6" has no am or pm, so it is a question rather than an answer.
  const bare = /\b(at|by)\s+(\d{1,2})(?=[\s.,]*$|\s+(?:for|on)\b)/i.exec(rest);
  if (bare) uncertain.push(`Is “${bare[0].trim()}” morning or evening?`);

  // "tomorrow by 5 pm": the date belongs to the deadline.
  if (found.by.time && !found.by.date && found.at.date && !found.at.time) {
    found.by.date = found.at.date;
    found.at.date = null;
  }
  let dueAt: number | null = null;
  if (found.by.date || found.by.time) {
    const date = found.by.date ?? today;
    dueAt = found.by.time ? toInstant(date, found.by.time, zone) : endOfDay(date, zone);
    if (dueAt < now) uncertain.push('That deadline has already passed.');
  }
  let availableAt: number | null = null;
  if (found.at.time) {
    availableAt = toInstant(found.at.date ?? found.by.date ?? today, found.at.time, zone);
    if (availableAt < now) uncertain.push('That time has already passed.');
  } else if (found.at.date && found.at.date !== today) availableAt = startOfDay(found.at.date, zone);
  if (dueAt && availableAt && dueAt < availableAt) uncertain.push('The deadline is before the start time.');

  let title = rest.replace(/#[\p{L}\p{N}-]+/gu, ' ').replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/^[\s,.;:]+|[\s,.;:]+$/g, '');
  if (!title) title = input.trim();
  title = title[0]!.toUpperCase() + title.slice(1);
  return { title, categoryId: guessCategory(input, cats), priority, estimate, availableAt, dueAt, uncertain };
}

export interface RoutineProposal { title: string; days: number[]; startTime: string | null; duration: number | null; categoryId: number | null; questions: string[] }

export function parseRoutine(input: string, cats: Category[]): RoutineProposal | null {
  if (!/\b(every|each|daily|weekdays|weekends|regular(?:ly)?)\b/i.test(input)) return null;
  const questions: string[] = [];
  let days: number[] = [];
  if (/\b(daily|every ?day|each day)\b/i.test(input)) days = [0, 1, 2, 3, 4, 5, 6];
  else if (/\b(weekdays|every weekday)\b/i.test(input)) days = [1, 2, 3, 4, 5];
  else if (/\bweekends?\b/i.test(input)) days = [0, 6];
  else days = [...new Set([...input.matchAll(new RegExp(`\\b${DAY_RE}s?\\b`, 'gi'))].map((m) => dayIndex(m[0].replace(/s$/i, ''))))].filter((d) => d >= 0).sort();
  if (!days.length) questions.push('Which weekdays?');
  const t = new RegExp(`\\b(${TIME_RE})(?=\\W|$)`, 'i').exec(input);
  const time = t ? parseTime(t[1]!) : null;
  if (!time) questions.push('What time does it start?');
  const title = input
    .replace(new RegExp(`\\b(?:at\\s+)?(?:${TIME_RE})(?=\\W|$)`, 'gi'), ' ')
    .replace(/\bfor (half an hour|[\w.]+[\s-]?(?:min(?:ute)?s?|h(?:ou)?rs?|h))\b/gi, ' ')
    .replace(new RegExp(`\\b(?:on\\s+)?${DAY_RE}s?\\b`, 'gi'), ' ')
    .replace(/\b(every ?day|every|each|daily|weekdays?|weekends?|regular(?:ly)?|day)\b/gi, ' ')
    .replace(/[\s,]+(and[\s,]+)*/g, ' ').replace(/^[\s,.;:]+|[\s,.;:]+$/g, '');
  return {
    title: title ? title[0]!.toUpperCase() + title.slice(1) : 'Routine', days, startTime: time?.time ?? null,
    duration: /\bfor\b/i.test(input) ? parseMinutes(input) : null, categoryId: guessCategory(input, cats), questions,
  };
}

/** Requests that need splitting or choosing, not a single card. */
export const looksLikePlanning = (s: string): boolean =>
  s.length > 220 || /\n\s*\S+[\s\S]*\n/.test(s)
  || /\b(prepare me|help me|plan (?:my|a|an|out|for)|break (?:down|up)|i have (?:\d+|an?|one|two|three|four) ?(?:min|hour|h\b)|(?:give|show) me (?:\d+|five|ten|twelve|some))\b/i.test(s)
  || /\b(?:\d+|five|ten|twelve) (?:more |distinct )?(?:systems?|designs?|exercises?|scenarios?|problems?)\b/i.test(s)
  || (/^design\b/i.test(s) && /\bin (?:\d+|an?|one|two|three|four)[\s-]?(?:min|h)/i.test(s));

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, ten: 10, twelve: 12, fifteen: 15 };

export interface BriefHints {
  budgetMinutes: number | null; count: number | null; direct: boolean; cardCap: number | null; exclusions: string[]; totalMinutes: number | null;
}

/** Facts the user stated outright. These override whatever a model infers. */
export function briefHints(s: string): BriefHints {
  const budget = /\bi have ((?:\d+(?:\.\d+)?|an?|one|two|three|four)[\s-]?(?:min(?:ute)?s?|h(?:ou)?rs?|h))\b/i.exec(s);
  const range = /\b(\d+)\s*(?:-|–|to)\s*(\d+)\s+(?:systems?|designs?|exercises?|scenarios?)/i.exec(s);
  const count = /\b(\d+|one|two|three|four|five|six|eight|ten|twelve|fifteen)\s+(?:more|distinct|systems?|designs?|exercises?|scenarios?)\b/i.exec(s);
  const cap = /\b(\d+)[- ]minute (?:cards|tasks|blocks)\b/i.exec(s);
  const total = /\bin ((?:\d+(?:\.\d+)?|an?|one|two|three|four)[\s-]?(?:min(?:ute)?s?|h(?:ou)?rs?|h))\b/i.exec(s);
  const ex = /\b(?:exclud(?:e|ing)|without|except|leave out)\s+([^.;\n]+)/i.exec(s);
  return {
    budgetMinutes: budget ? parseMinutes(budget[1]!) : null,
    count: range ? Math.min(12, Number(range[2])) : count ? (NUMBERS[count[1]!.toLowerCase()] ?? Number(count[1])) : null,
    direct: /\badd (?:them|it|these|all(?: of them)?|everything) (?:all )?to (?:my |the )?queue\b/i.test(s),
    cardCap: cap ? Number(cap[1]) : null,
    exclusions: ex ? ex[1]!.split(/,|\band\b|\bor\b/i).map((x) => x.trim()).filter(Boolean) : [],
    totalMinutes: total ? parseMinutes(total[1]!) : null,
  };
}
