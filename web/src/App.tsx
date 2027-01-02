import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, newId, type ActionOptions, type Action, type Catalog, type State } from './api.ts';
import { Capture } from './Capture.tsx';
import { AddTopics } from './Categories.tsx';
import { DayPlan } from './DayPlan.tsx';
import { Editor } from './Editor.tsx';
import { clock, Focus, useClock } from './Focus.tsx';
import { places } from './move.ts';
import { Plans } from './Plans.tsx';
import { Queue } from './Queue.tsx';
import { Reviews } from './Reviews.tsx';
import { Settings } from './Settings.tsx';
import { Setup } from './Setup.tsx';
import { Today } from './Today.tsx';
import { Context, Dialog, hue, type AppContext, type Confirmation, type Toast, useApp } from './ui.tsx';

const route = () => location.hash.replace(/^#\/?/, '').split('/');

const OFFERED = 'focusqueue-plan-offered';
const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };

const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** The running timer, kept in view on every other screen. */
function Running() {
  const { state: { focus: f } } = useApp();
  const t = f.current!;
  const now = useClock(true);
  return <a href="#/" className={`pill-now a-${hue(t.area)}`} title={`Back to ${t.title}`}><span className="sr-only">Back to the running task, </span><span className="dot" aria-hidden="true" />{clock(t.trackedMs + Math.max(0, now - f.now))}</a>;
}

/** Older links lead to the category the posts live in. */
function ToBlogs() {
  const { catalog, reloadCatalog } = useApp();
  const id = catalog.categories.find((c) => c.blogs)?.id;
  useEffect(() => { if (id) location.replace(`#/categories/${id}`); else void reloadCatalog(); /* eslint-disable-next-line */ }, [id]);
  return <p className="empty">Loading…</p>;
}

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [path, setPath] = useState(route);
  const [offline, setOffline] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const latest = useRef<State | null>(null);
  latest.current = state;

  const refresh = useCallback(async () => {
    if (pending.current) return;
    try {
      const next = await api<State>('GET', '/focus');
      if (!pending.current) setState(next);
      setOffline(null);
    } catch (e) { setOffline((e as Error).message); }
  }, []);
  const reloadCatalog = useCallback(async () => setCatalog(await api<Catalog>('GET', '/categories')), []);

  useEffect(() => {
    void refresh();
    reloadCatalog().catch(() => {});
    const timer = setInterval(refresh, 15_000);
    const onHash = () => setPath(route());
    window.addEventListener('focus', refresh);
    window.addEventListener('hashchange', onHash);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('hashchange', onHash); };
  }, [refresh, reloadCatalog]);

  // The page scrolls inside the shell, so each screen has to start at its top.
  const place = path.join('/');
  useEffect(() => {
    document.getElementById('main')?.scrollTo(0, 0);
    // An older message would push the editor's Save button up.
    if (place.startsWith('edit/')) setToast(null);
  }, [place]);
  // Saving an edit returns to the screen it was opened from.
  if (path[0] !== 'edit') places.last = place;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const box = document.querySelector<HTMLTextAreaElement>('.dock textarea');
      if (e.key === '/' && box && !(e.target as HTMLElement).closest('input, textarea, select, dialog')) { e.preventDefault(); box.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The first visit of a day starts with its plan. It is offered once, so Focus stays reachable.
  const day = state?.focus.day;
  const home = !path[0];
  const offered = useRef(stored(OFFERED));
  useEffect(() => {
    if (!day || offered.current === day.date) return;
    // Someone who began elsewhere, such as starting a task from the queue, is not sent to the plan.
    if (home && !day.offer) return;
    offered.current = day.date;
    try { localStorage.setItem(OFFERED, day.date); } catch { /* Private windows can refuse storage. */ }
    if (home) location.replace('#/day');
  }, [home, day?.offer, day?.date]);

  // Wake exactly when the next waiting task is released.
  const release = state?.focus.current ? null : state?.focus.nextRelease?.at;
  useEffect(() => {
    if (!release) return;
    const t = setTimeout(refresh, Math.min(Math.max(release - Date.now() + 300, 500), 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [release, refresh]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 12_000 : 6_000);
    return () => clearTimeout(t);
  }, [toast]);

  const app = useMemo<AppContext | null>(() => {
    if (!state || !catalog) return null;
    const fail = (e: unknown) => {
      setToast({ text: e instanceof Error ? e.message : 'Something went wrong', tone: 'error' });
      if (e instanceof ApiError && e.code.startsWith('stale')) { pending.current = false; void refresh(); }
    };
    const act = async (action: Action, options?: ActionOptions, taskId?: number): Promise<any> => {
      // Repeated keystrokes while a transition is in flight are ignored.
      if (pending.current) return undefined;
      pending.current = true;
      setBusy(true);
      const retry = (extra: ActionOptions) => () => { void act(action, { ...options, ...extra }, taskId).then((r) => { if (r && action === 'choose') location.hash = '#/'; }); };
      try {
        const r = await api('POST', '/focus/actions', { action, options, taskId, revision: latest.current!.focus.revision, commandId: newId() });
        setState({ focus: r.focus, today: r.today });
        if (r.message || r.warnings?.length) setToast({ text: [r.message, ...(r.warnings ?? [])].filter(Boolean).join(' ') });
        return r;
      } catch (e) {
        const code = e instanceof ApiError ? e.code : '';
        const title = (e as Error).message;
        if (code === 'confirm_switch' || code === 'confirm_pin') setConfirmation({ title, options: [{ label: code === 'confirm_pin' ? 'Replace pin' : 'Switch', run: retry({ confirm: true }) }] });
        else if (code === 'confirm_scope') setConfirmation({ title, options: [{ label: 'Finish it first', run: retry({ current: 'keep' }) }, { label: 'Switch now', run: retry({ current: 'switch' }) }] });
        else if (code === 'needs_reconciliation' && action === 'reopen') setConfirmation({ title, options: [{ label: 'Remove credit only', run: retry({ keepLater: true }) }] });
        else fail(e);
        return undefined;
      } finally {
        pending.current = false;
        setBusy(false);
      }
    };
    return {
      state, catalog, busy, setState, refresh, reloadCatalog, act, toast: setToast, confirm: setConfirmation,
      attempt: async (fn) => { try { return await fn(); } catch (e) { fail(e); return undefined; } },
    };
  }, [state, catalog, busy, refresh, reloadCatalog]);

  if (!app) return <main className="page center"><p className="empty">{offline ?? 'Loading…'}</p></main>;
  if (!app.state.focus.setupDone) return <Context.Provider value={app}><Setup /></Context.Provider>;

  const [view = '', arg, part = ''] = path;
  const sub = part ? decoded(part) : null;
  const { focus, today } = app.state;
  const ended = focus.state === 'suspended';
  const page = view === 'queue' ? <Queue /> : view === 'day' ? <DayPlan /> : view === 'categories' || view === 'settings' ? <Settings tab={view === 'settings' ? arg ?? '' : ''} place={{ id: view === 'categories' && arg ? Number(arg) : null, sub }} /> : view === 'today' ? <Today /> : view === 'reviews' ? <Reviews /> : view === 'blogs' || (view === 'settings' && arg === 'reading') ? <ToBlogs />
    : view === 'plans' ? <Plans id={arg ? Number(arg) : null} /> : view === 'edit' ? <Editor key={place} kind={arg ?? ''} id={part} /> : <Focus />;
  const pill = !!focus.current?.running && view !== '';
  const box = view === 'categories' && catalog?.categories.some((c) => c.blogs && c.id === Number(arg)) ? null : view === 'categories' && arg ? <AddTopics key={`${arg}/${part}`} id={Number(arg)} sub={sub} /> : view === 'edit' || view === 'settings' || (view === 'plans' && arg) ? null : <Capture tries={view === ''} />;
  const link = (to: string, text: string, count?: number) => <a href={`#/${to}`} aria-current={view === to || (to === 'settings' && view === 'categories') ? 'page' : undefined}>{text}{!!count && <span>{count}</span>}</a>;
  const zoned = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: focus.zone, ...o }).format(focus.now);
  return (
    <Context.Provider value={app}>
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
      <header className="top">
        <a className="brand" href="#/"><svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="11" cy="11" r="9" /><path d="M11 6v5l3 2" /></svg>FocusQueue</a>
        <nav aria-label="Main">{link('', 'Focus')}{link('queue', 'Queue', focus.counts.eligible)}{link('today', 'Today', today.completed)}{link('reviews', 'Reviews', focus.counts.reviewsDue)}{link('settings', 'Settings')}</nav>
        <div className="top-day">
          {pill ? <Running /> : <span className="wide-only">{zoned({ weekday: 'short' })} {zoned({ day: 'numeric', month: 'short' })}, {zoned({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</span>}
          <a href="#/day" className={pill ? 'wide-only' : undefined} aria-current={view === 'day' ? 'page' : undefined}>Plan day</a>
          <button disabled={busy} onClick={() => { location.hash = '#/'; void app.act(ended ? 'resume' : 'end_day'); }}>{ended ? 'Resume day' : 'End day'}</button>
        </div>
      </header>
      {offline && <p className="banner error" role="alert">{offline}</p>}
      <main id="main" tabIndex={-1} className={`page ${view}`}>{page}</main>
      <div className={`dock ${box || toast ? '' : 'bare'}`}><div className="dock-in">
        <div role="status">
          {toast && (
            <div className="toast">
              <span>{toast.text}</span>
              <div>
                {toast.edit && <button className="undo" onClick={() => { location.hash = `#/edit/task/${toast.edit}`; setToast(null); }}>Edit steps</button>}
                {toast.undo && <button className="undo" onClick={() => { toast.undo!(); setToast(null); }}>Undo</button>}
                <button onClick={() => setToast(null)}>Dismiss</button>
              </div>
            </div>
          )}
        </div>
        {box}
      </div></div>
      {confirmation && (
        <Dialog title={confirmation.title} onClose={() => setConfirmation(null)}>
          <div className="row end">
            <button onClick={() => setConfirmation(null)}>Cancel</button>
            {confirmation.options.map((o, i) => <button key={o.label} className={i === confirmation.options.length - 1 ? 'primary' : ''} onClick={() => { setConfirmation(null); o.run(); }}>{o.label}</button>)}
          </div>
        </Dialog>
      )}
    </Context.Provider>
  );
}
