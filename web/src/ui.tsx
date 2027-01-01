import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Action, ActionOptions, Catalog, Follow, Priority, State } from './api.ts';
import { localDate, localTime, toInstant } from '../../server/time.ts';

/** `edit` is the task a message is about, when its steps are worth a look. */
export interface Toast { text: string; undo?: () => void; edit?: number; tone?: 'error' }
export interface Confirmation { title: string; options: { label: string; run: () => void }[] }

export interface AppContext {
  state: State; catalog: Catalog; busy: boolean;
  setState(s: State): void;
  refresh(): Promise<void>;
  reloadCatalog(): Promise<void>;
  act(action: Action, options?: ActionOptions, taskId?: number): Promise<any>;
  /** Runs a request, showing failures as a message. Resolves to undefined on failure. */
  attempt<T>(fn: () => Promise<T>): Promise<T | undefined>;
  toast(t: Toast): void;
  confirm(c: Confirmation): void;
}
export const Context = createContext<AppContext>(null as never);
export const useApp = () => useContext(Context);

export const PRIORITY_LABEL: Record<Priority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
const HUES = ['olive', 'purple', 'rose', 'teal', 'blue', 'amber'];
export const hue = (area: string) => {
  const known = ([[/^inbox/i, 'grey'], [/^(prof|work|job)/i, 'blue'], [/^(pers|health|home)/i, 'amber'], [/interview/i, 'teal'], [/read|learn/i, 'rose']] as const).find(([re]) => re.test(area));
  return known ? known[1] : HUES[[...area].reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 997, 0) % HUES.length]!;
};
/** A color per area. The area is always written beside it, so the color only repeats it. */
export const Dot = ({ area }: { area: string }) => <span aria-hidden="true" className={`dot a-${hue(area)}`} />;

export function formatWhen(ms: number, zone: string, now = Date.now()): string {
  const day = localDate(ms, zone);
  const time = localTime(ms, zone);
  if (day === localDate(now, zone)) return time;
  return new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
}
export const place = (area: string, category: string) => (area === category ? area : `${area}, ${category}`);
export const formatDate = (d: string) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${d}T00:00:00Z`));

/** A nearby date, such as “Wed 30 Dec”. */
export const shortDate = (date: string) => formatDate(date).replace(/,? \d{4}$/, '').replace(',', '');

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

/** A wall-clock picker in the app's zone, not the browser's. */
export function DateTime({ value, onChange, zone }: { value: number | null; onChange: (ms: number | null) => void; zone: string }) {
  return <input type="datetime-local" value={value ? `${localDate(value, zone)}T${localTime(value, zone)}` : ''}
    onChange={(e) => { const [d, t] = e.target.value.split('T'); onChange(d && t ? toInstant(d, t.slice(0, 5), zone) : null); }} />;
}

export function CategorySelect({ value, onChange, empty, label }: { value: number | null; onChange: (id: number | null) => void; empty?: string; label?: string }) {
  const { catalog } = useApp();
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {empty !== undefined && <option value="">{empty}</option>}
      {catalog.areas.filter((a) => !a.archived && !(empty === 'Inbox' && a.name === 'Inbox')).map((a) => (
        <optgroup key={a.id} label={a.name}>
          {catalog.categories.filter((c) => c.areaId === a.id && !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export function PrioritySelect({ value, onChange, inherit = 'Inherit', label }: { value: Priority | null; onChange: (p: Priority | null) => void; inherit?: string; label?: string }) {
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as Priority | null)}>
      <option value="">{inherit}</option>
      {(Object.keys(PRIORITY_LABEL) as Priority[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
    </select>
  );
}

export function FollowSelect({ value, onChange, inherit, chips }: { value: Follow | null; onChange: (f: Follow | null) => void; inherit?: string; chips?: boolean }) {
  const [gaps, setGaps] = useState(value?.mode === 'series' ? value.gaps.join(', ') : '1, 3, 7, 14');
  const commit = (s: string) => {
    const list = s.split(/[\s,]+/).filter(Boolean).map(Number);
    if (list.length && list.every((n) => Number.isInteger(n) && n > 0)) onChange({ mode: 'series', gaps: list });
  };
  const pick = (m: string) => {
    onChange(m === 'series' ? { mode: 'series', gaps: [1, 3, 7, 14] } : m === 'one' ? { mode: 'one', days: 1 } : m === 'none' ? { mode: 'none' } : null);
    if (m === 'series') setGaps('1, 3, 7, 14');
  };
  return (
    <span className="inline">
      {chips ? ([['series', 'Revision series'], ['one', 'One follow-up'], ['none', 'Nothing']] as const).map(([m, text]) => <button key={m} type="button" className="chip" aria-pressed={value?.mode === m} onClick={() => value?.mode !== m && pick(m)}>{text}</button>) : <select aria-label="After completion" value={value?.mode ?? ''} onChange={(e) => pick(e.target.value)}>
        {inherit !== undefined && <option value="">{inherit}</option>}
        <option value="series">Revision series</option>
        <option value="one">One follow-up</option>
        <option value="none">Nothing</option>
      </select>}
      {value?.mode === 'one' && <>in <input aria-label="Days until follow-up" className="tiny" type="number" min={1} max={730} value={value.days} onChange={(e) => { const n = Number(e.target.value); if (n > 0) onChange({ mode: 'one', days: n }); }} /> day{value.days === 1 ? '' : 's'}</>}
      {value?.mode === 'series' && <>after <input aria-label="Gaps in days" className="short" value={gaps} onChange={(e) => setGaps(e.target.value)} onBlur={() => commit(gaps)} /> days</>}
    </span>
  );
}

export function TagInput({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [text, setText] = useState(value.join(', '));
  const joined = value.join(', ');
  useEffect(() => setText(joined), [joined]);
  return <input value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={() => onChange(text.split(',').map((s) => s.trim()).filter(Boolean))} />;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
      <div className="dialog"><h2>{title}</h2>{children}</div>
    </dialog>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

export function safeLink(s: string): string | null {
  try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; } catch { return null; }
}
/** A command to paste elsewhere. */
function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(t); }, [copied]);
  return (
    <button type="button" className="command" title="Copy" aria-label={copied ? 'Copied' : `Copy ${text}`} onClick={(e) => { e.preventDefault(); navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {}); }}>{text}
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">{copied ? <path d="M2.5 7.5l3 3 6-7" /> : <><rect x="4.5" y="4.5" width="7.5" height="7.5" rx="1.5" /><path d="M9.5 2H3.5A1.5 1.5 0 0 0 2 3.5v6" /></>}</svg></button>
  );
}

/** Text with `commands` to copy, and its web addresses as short links. */
export function Linked({ text }: { text: string }) {
  return <>{text.split(/`([^`]+)`/).map((part, n) => (n % 2 ? <Command key={n} text={part} /> : <Links key={n} text={part} />))}</>;
}
function Links({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)])/).map((part, n) => {
    const href = n % 2 ? safeLink(part) : null;
    if (!href) return part;
    const u = new URL(href);
    const short = (u.host.replace(/^www\./, '') + u.pathname).replace(/\/$/, '');
    return <a key={n} href={href} title={href} target="_blank" rel="noreferrer noopener">{short.length > 60 ? `${short.slice(0, 59)}…` : short}</a>;
  })}</>;
}
export function LinkOrText({ value }: { value: string }) {
  const href = safeLink(value);
  return href ? <a href={href} target="_blank" rel="noreferrer noopener">{value}</a> : <>{value}</>;
}
