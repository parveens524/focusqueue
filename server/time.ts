/**
 * Zone-aware date helpers. Instants are epoch milliseconds (UTC); local dates
 * are `YYYY-MM-DD` strings. Nothing here may use the machine's own zone.
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

export function isValidZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function parts(ms: number, zone: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of formatter(zone).formatToParts(ms)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function localDate(ms: number, zone: string): string {
  const p = parts(ms, zone);
  return `${p.year}-${pad(p.month!)}-${pad(p.day!)}`;
}

export function localTime(ms: number, zone: string): string {
  const p = parts(ms, zone);
  return `${pad(p.hour!)}:${pad(p.minute!)}`;
}

function offsetAt(ms: number, zone: string): number {
  const p = parts(ms, zone);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Instant of a wall-clock time. Checks the offset twice to land right around DST changes. */
export function toInstant(date: string, time: string, zone: string): number {
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(wall)) throw new Error(`Invalid local date or time: ${date} ${time}`);
  const first = wall - offsetAt(wall, zone);
  return wall - offsetAt(first, zone);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

export const startOfDay = (date: string, zone: string) => toInstant(date, '00:00', zone);
/** Last second of the local day: what a date-only deadline means. */
export const endOfDay = (date: string, zone: string) => startOfDay(addDays(date, 1), zone) - 1000;

/** 0 = Sunday … 6 = Saturday. */
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

export const isTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** Split [start, end) at local midnights. */
export function splitByDay(start: number, end: number, zone: string): { date: string; ms: number }[] {
  const out: { date: string; ms: number }[] = [];
  let at = start;
  while (at < end) {
    const date = localDate(at, zone);
    const next = Math.min(end, startOfDay(addDays(date, 1), zone));
    out.push({ date, ms: next - at });
    at = next;
  }
  return out;
}

export function humanDuration(ms: number): string {
  const min = Math.max(1, Math.round(ms / MINUTE));
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${Math.round(h / 24)} days`;
}
