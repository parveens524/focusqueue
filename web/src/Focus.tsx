import { useEffect, useState } from 'react';
import { api, type DailyView, type DayView, type Follow, type Interview, type QueueView, type State } from './api.ts';
import { DateTime, Dot, Field, FollowSelect, formatDate, formatWhen, hue, Linked, LinkOrText, place, safeLink, useApp } from './ui.tsx';
import { addToday, moveTopics } from './move.ts';
import { byPhase, PHASES, type Phase } from '../../server/steps.ts';
import { addDays, localDate, localTime, MINUTE } from '../../server/time.ts';

export function Focus() {
  const { state: { focus: f }, act } = useApp();
  return (
    <div className="focus">
      <Day />
      <Scope />
      {f.notice && <p className="banner">{f.notice} <button className="link" onClick={() => void act('dismiss_notice')}>Dismiss</button></p>}
      <HiddenDeadlines />
      {f.current ? <Card key={f.current.id} /> : <Idle />}
    </div>
  );
}

export function HiddenDeadlines() {
  const app = useApp();
  const { state: { focus: f }, act } = app;
  const first = f.hiddenDeadlines[0];
  if (!first) return null;
  if (first.shelved) {
    return (
      <p className="banner warn">Not in your queue: “{first.title}” {first.overdue ? 'is overdue' : `is due at ${formatWhen(first.dueAt, f.zone)}`}
        {f.hiddenDeadlines.length > 1 && `, and ${f.hiddenDeadlines.length - 1} more`}. <button className="link" onClick={() => void moveTopics(app, [first.id], 'queue', first.title)}>Add it to the queue</button></p>
    );
  }
  return (
    <p className="banner warn">{f.scope.day ? 'Not in today’s plan' : 'Hidden by this filter'}: “{first.title}” {first.overdue ? 'is overdue' : `is due at ${formatWhen(first.dueAt, f.zone)}`}
      {f.hiddenDeadlines.length > 1 && `, and ${f.hiddenDeadlines.length - 1} more`}. {f.scope.day && !f.scope.maxMinutes ? <button className="link" onClick={() => void addToday(app, first.id, first.title)}>Add it to today</button> : <button className="link" onClick={() => void act('scope', { scope: {}, maxMinutes: null })}>Show everything</button>}</p>
  );
}

/** The day on one line: targets, the next interview, finished work, now, and what opens later. */
function Day() {
  const app = useApp();
  const f = app.state.focus;
  /** A target leads to its task, or to where one can be chosen. */
  const pick = async (s: DailyView['slots'][number]) => {
    if (s.status === 'done') return app.toast({ text: `${s.label} is done for today.` });
    if (s.status === 'needs_definition') { location.hash = '#/settings/day'; return; }
    if (s.status === 'deferred') return app.toast({ text: s.reason ?? `${s.label} is set aside for today.` });
    if (!s.taskId) { location.hash = s.kind === 'reading' ? '#/settings/reading' : `#/categories${s.categoryId ? `/${s.categoryId}` : ''}`; return; }
    if (s.taskId === f.current?.id) return app.toast({ text: 'You are on it now.' });
    if (await app.act('pin', {}, s.taskId)) app.toast({ text: `Up next: ${s.title}`, undo: () => void app.act('unpin') });
  };
  const [data, setData] = useState<{ day: DayView; daily: DailyView; interviews: Interview[]; queue: QueueView } | null>(null);
  useEffect(() => {
    let stale = false;
    Promise.all([api<DayView>('GET', '/history'), api<DailyView>('GET', '/daily-plan'), api('GET', '/interviews'), api<QueueView>('GET', '/queue')])
      .then(([day, daily, i, queue]) => { if (!stale) setData({ day, daily, interviews: i.interviews, queue }); }).catch(() => {});
    return () => { stale = true; };
  }, [f.revision]);
  if (!data) return <section className="day" aria-label="Your day" />;
  const { day, daily } = data;
  const minute = (ms: number) => { const [h, m] = localTime(ms, f.zone).split(':'); return Number(h) * 60 + Number(m); };
  const past = [...day.completed, ...day.followups, ...day.reviews].map((e) => { const end = minute(e.at); const size = e.minutes || 5; return { key: `p${e.at}`, title: e.title, area: e.category.split('/')[0]!, start: Math.max(0, end - size), size: Math.min(size, end), ahead: false }; });
  const ahead = data.queue.excluded.filter((t) => t.group === 'waiting').flatMap((t) => {
    const at = Math.max(t.availableAt ?? 0, t.snoozeUntil ?? 0);
    return at > f.now && localDate(at, f.zone) === day.date ? [{ key: `a${t.id}`, title: t.title, area: t.area, start: minute(at), size: t.estimate ?? 15, ahead: true }] : [];
  }).sort((a, b) => a.start - b.start);
  const now = minute(f.now);
  const blocks = [...past, ...ahead];
  // Waking hours by default, and the whole morning or evening once something falls outside them.
  const from = Math.min(now, ...blocks.map((b) => b.start)) < 360 ? 0 : 360;
  const to = Math.max(now, ...blocks.map((b) => b.start + (b.ahead ? 1 : b.size))) > 1320 ? 1440 : 1320;
  const x = (m: number) => (Math.min(Math.max(m, from), to) - from) / (to - from) * 100;
  const hour = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const interview = data.interviews.find((i) => i.status === 'confirmed' && i.startAt && i.startAt > f.now);
  const soon = (ms: number) => (localDate(ms, f.zone) === addDays(day.date, 1) ? `tomorrow ${localTime(ms, f.zone)}` : formatWhen(ms, f.zone, f.now));
  return (
    <section className="day" aria-label="Your day">
      <ul className="targets">
        {daily.slots.map((s) => <li key={s.id}><button title={s.title ?? s.reason ?? undefined} onClick={() => void pick(s)}><span aria-hidden="true" className={`ring ${s.status === 'done' ? 'done' : ''}`} />{s.label}{s.status === 'done' && <span className="sr-only">, done</span>}</button>
          {s.status === 'needs_definition' ? <a href="#/settings/day">Define it</a> : <span className="wide-only">{s.status === 'done' ? 'Done' : s.taskId && s.taskId === f.current?.id ? 'Now' : s.status === 'deferred' ? 'Deferred' : `${s.minutes}m`}</span>}</li>)}
        {interview && <li className="wide-only"><Dot area="Interview" /><span title={[interview.round, interview.company].filter(Boolean).join(' at ')}>Interview</span><span>{soon(interview.startAt!)}</span></li>}
      </ul>
      <div role="img" aria-label={[`${past.length} finished today`, ahead[0] && `next ${ahead[0].title} at ${hour(ahead[0].start)}`].filter(Boolean).join(', ')}>
        <div className="ribbon">
          {blocks.map((b) => <span key={b.key} title={`${hour(b.start)} ${b.title}`} className={`a-${hue(b.area)} ${b.ahead ? 'ahead' : ''}`} style={{ left: `min(${x(b.start)}%, 100% - 8px)`, width: `${x(b.start + b.size) - x(b.start)}%` }} />)}
          <span className="now" style={{ left: `min(${x(now)}%, 100% - 2px)` }} />
        </div>
        <div className="hours">{[0, 1, 2, 3, 4].map((n) => <span key={n}>{hour(from + (to - from) * n / 4)}</span>)}</div>
      </div>
    </section>
  );
}

function Scope() {
  const { state: { focus: f }, act } = useApp();
  if (f.selection) {
    return <p className="scope">Your selection: {f.selection.remaining} of {f.selection.total} left, {f.selection.minutes} min <button className="link" onClick={() => void act('clear_selection')}>Return to full queue</button></p>;
  }
  // Today's plan is the normal state of a planned day, so it needs no reminder.
  if (!(f.scope.name && !f.scope.day) && !f.scope.maxMinutes) return null;
  return <p className="scope">Showing {[f.scope.name?.replace('/', ' / '), f.scope.maxMinutes && `up to ${f.scope.maxMinutes} min`].filter(Boolean).join(', ')} <button className="link" onClick={() => void act('scope', { scope: {}, maxMinutes: null })}>Show everything</button></p>;
}

export function useClock(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const TICKS = Array.from({ length: 120 }, (_, i) => {
  const turn = i * Math.PI / 60;
  const at = (r: number) => [(180 + r * Math.sin(turn)).toFixed(1), (180 - r * Math.cos(turn)).toFixed(1)] as const;
  return { inner: at(i % 10 ? 154 : 148), outer: at(170) };
});

/** A one-hour face. The estimate is tinted and time spent is solid; longer estimates share the full circle. */
function Dial({ spent, estimate, time, pace }: { spent: number; estimate: number | null; time: string; pace: string }) {
  const lap = Math.min(estimate ?? 0, 60);
  const done = estimate ? spent * (lap / estimate) : spent;
  return (
    <div className="dial">
      <svg viewBox="0 0 360 360" aria-hidden="true"><circle cx="180" cy="180" r="134" />
        {TICKS.map(({ inner, outer }, i) => <line key={i} x1={inner[0]} y1={inner[1]} x2={outer[0]} y2={outer[1]} className={i / 2 < done ? 'on' : i / 2 < lap ? 'plan' : undefined} />)}</svg>
      <div><span className={`clock ${time.length > 5 ? 'long' : ''}`} role="timer" aria-label="Time tracked">{time}</span><span className="pace">{pace}</span></div>
    </div>
  );
}

/** Ticked steps are a convenience for the card in front of you, so they stay in this browser. */
function useTicks(taskId: number): [string[], (step: string) => void] {
  const KEY = 'focusqueue-steps';
  const [ticked, setTicked] = useState<string[]>(() => { try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return s[taskId] ?? []; } catch { return []; } });
  return [ticked, (n) => {
    const next = ticked.includes(n) ? ticked.filter((x) => x !== n) : [...ticked, n];
    setTicked(next);
    try {
      const { [taskId]: _old, ...rest } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      // Only the latest cards are worth remembering.
      localStorage.setItem(KEY, JSON.stringify({ ...Object.fromEntries(Object.entries(rest).slice(-49)), [taskId]: next }));
    } catch { /* Private windows can refuse storage. */ }
  }];
}

function Card() {
  const app = useApp();
  const { state: { focus: f }, act, busy } = app;
  const t = f.current!;
  const now = useClock(t.running);
  const [notes, setNotes] = useState(t.notes as string);
  const [artifact, setArtifact] = useState(t.artifact as string);
  const [follow, setFollow] = useState<Follow | null>(null);
  const [panel, setPanel] = useState<'later' | 'blocked' | 'waiting' | 'notes' | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [ticked, tick] = useTicks(t.id);
  const toggle = (p: typeof panel) => setPanel(panel === p ? null : p);
  const split = splitSteps(t.checklist);
  // With a long list on the card, its text moves to the notes.
  const crowded = split || t.checklist.length > 4;
  // The server's figure is a snapshot; add the seconds since it was taken.
  const tracked = t.trackedMs + (t.running ? Math.max(0, now - f.now) : 0);

  const spent = tracked / MINUTE;
  const left = t.estimate ? t.estimate - spent : 0;
  const pace = !t.estimate ? 'No estimate' : !tracked ? `${t.estimate} min estimate` : left >= 0 ? `${Math.ceil(left)} of ${t.estimate} min left` : `${Math.ceil(-left)} min over the estimate`;

  const finish = async (options: Parameters<typeof act>[1] = {}) => {
    const r = await act('done', { notes, artifact, ...(follow ? { follow } : {}), ...options }, t.id);
    if (r?.scheduled?.date) {
      const { taskId } = r.scheduled;
      app.toast({
        text: `${r.message ? `${r.message} ` : ''}Next ${r.scheduled.mode === 'one' ? 'follow-up' : 'review'} on ${formatDate(r.scheduled.date)}`,
        undo: () => void app.attempt(async () => app.setState(await api<State>('PATCH', `/tasks/${taskId}/follow-up`, { stop: true }))),
      });
    }
  };
  const saveNotes = () => { if (notes !== t.notes || artifact !== t.artifact) void app.attempt(async () => { await api('PATCH', `/tasks/${t.id}`, { revision: t.revision, notes, artifact }); await app.refresh(); }); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, textarea, select, button, a, dialog, summary')) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') return setPanel(null);
      if (k === 's') void act(t.running ? 'pause' : 'start', {}, t.id);
      else if (k === 'd' && t.kind === 'task') void finish();
      else if (k === 'l') setPanel('later');
      else if (k === 'b') setPanel('blocked');
      else if (k === 'n') void skipOnce(app);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const run = () => { setPanel(null); void act(t.running ? 'pause' : 'start', {}, t.id); };
  const extra = (text: string) => <span className="wide-only">{text}</span>;
  return (
    <article className={`card a-${hue(t.area)} ${t.running ? 'running' : ''} ${panel ? 'open' : ''} ${crowded ? 'crowded' : ''}`} aria-labelledby="current-title">
      {f.urgent && <p className="banner warn">Urgent: “{f.urgent.title}”. {f.urgent.reason} <button className="link" onClick={() => void act('choose', { confirm: true }, f.urgent!.id)}>Switch now</button></p>}
      {t.interruption && (
        <p className="banner warn">FocusQueue was closed or asleep from {formatWhen(t.interruption.from, f.zone)} to {formatWhen(t.interruption.to, f.zone)}. Count that time?{' '}
          <button className="link" onClick={() => void act('resolve_gap', { count: true })}>Count it</button> <button className="link" onClick={() => void act('resolve_gap', { count: false })}>Leave it out</button></p>
      )}
      <div className="card-in">
        <div className="card-text">
          <div className="card-head">
            <div className="card-top"><span className="place">{place(t.area, t.category)}</span><span>{t.reason}</span>{t.dueAt && !/due/i.test(t.reason ?? '') && <span>Due {formatWhen(t.dueAt, f.zone, f.now)}</span>}</div>
            <h1 id="current-title">{t.title}</h1>
            {t.description && !crowded && <p className="lead">{t.description}</p>}
            {!panel && <>
              {t.relevance && !crowded && <p className="muted">{t.relevance}</p>}
              {t.scenario && t.scenario.cards > 1 && (
                <p className="muted">{t.scenario.title}, {t.partTitle ? `part ${t.partIndex}: ${t.partTitle}` : `card ${t.scenario.done + 1} of ${t.scenario.cards}`}. {t.scenario.remainingMinutes} min remaining.</p>
              )}
              {t.review && <p className="muted">Reviewing “{t.review.source}”, {t.review.passed} of {t.review.rounds} rounds passed.</p>}
            </>}
            {t.sourceUrl && safeLink(t.sourceUrl) && <p><a href={safeLink(t.sourceUrl)!} target="_blank" rel="noreferrer noopener">Open the article</a></p>}
          </div>

          {!panel && t.kind === 'task' && !t.checklist.length && <p className="ask">What are the small steps here? <a href={`#/edit/task/${t.id}`}>See suggested steps</a></p>}
          {!panel && t.checklist.length > 0 && <StepList steps={t.checklist} split={split} ticked={ticked} tick={tick} />}
          {t.kind === 'review' && (revealed
            ? <div className="old"><p className="pre">{t.review?.sourceNotes || 'You saved no notes on the original.'}</p>{t.review?.sourceArtifact && <LinkOrText value={t.review.sourceArtifact} />}</div>
            : <p><button className="link" onClick={() => setRevealed(true)}>Reveal my earlier notes</button> <span className="muted">Try it from memory first.</span></p>)}
          {!panel && t.scenario?.earlier.map((e) => (
            <details key={e.title} open><summary>From “{e.title}”</summary><p className="pre muted">{e.notes}</p>{e.artifact && <p><LinkOrText value={e.artifact} /></p>}</details>
          ))}
          {!panel && !crowded && t.doneWhen && <p className="done-when"><strong>Done when</strong> {t.doneWhen}</p>}

          {panel && <div onKeyDown={(e) => { if (e.key === 'Escape') { saveNotes(); setPanel(null); } }}>
            {panel === 'later' && <Later />}
            {panel === 'blocked' && <Blocked />}
            {panel === 'waiting' && <Waiting finish={(date) => void finish({ outcome: 'waiting', date })} />}
            {panel === 'notes' && <div className="tray tall">
              {crowded && t.description && <p className="muted">{t.description}</p>}
              {crowded && t.doneWhen && <p className="done-when"><strong>Done when</strong> {t.doneWhen}</p>}
              {t.kind === 'task' && <div className="row"><span>When you finish</span><FollowSelect chips value={follow ?? t.follow} onChange={setFollow} /></div>}
              <Field label="Notes"><textarea autoFocus rows={2} placeholder="Saved with this task" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} /></Field>
              {t.kind === 'task' && <Field label="Link to a diagram or file"><input value={artifact} onChange={(e) => setArtifact(e.target.value)} onBlur={saveNotes} /></Field>}
            </div>}
          </div>}
        </div>
        <Dial spent={spent} estimate={t.estimate} time={clock(tracked)} pace={pace} />
      </div>

      <div className="card-act">
        <div className="actions">
          {t.kind !== 'review' ? <>
            <button className={`big ${t.running ? '' : 'accent'}`} disabled={busy} onClick={run}>{t.running ? 'Pause' : tracked ? 'Resume' : 'Start'}</button>
            <button className={`big ${t.running ? 'accent' : ''}`} disabled={busy} onClick={() => void finish()}>Done</button>
          </> : <>
            <button className="big accent" disabled={busy} onClick={() => void finish({ outcome: 'recalled' })}>Recalled it alone</button>
            <button className="big" disabled={busy} onClick={() => void finish({ outcome: 'helped' })}>Needed help</button>
            <button className="big" disabled={busy} onClick={() => void finish({ outcome: 'failed' })}>Could not recall</button>
          </>}
        </div>
        <div className="quiets">
          {t.kind === 'review' && <button disabled={busy} onClick={run}>{t.running ? 'Pause' : tracked ? 'Resume' : 'Start'}{extra(' timer')}</button>}
          {t.kind === 'followup' && <button aria-expanded={panel === 'waiting'} onClick={() => toggle('waiting')}>Still waiting</button>}
          <button aria-expanded={panel === 'later'} onClick={() => toggle('later')}>Not now</button>
          <button aria-expanded={panel === 'blocked'} onClick={() => toggle('blocked')}>Blocked</button>
          <a className="button" href="#/queue">Switch{extra(' task')}</a>
          {t.kind === 'task' && <a className="button" href={`#/edit/task/${t.id}`}>Steps</a>}
          <button aria-expanded={panel === 'notes'} onClick={() => toggle('notes')}>Notes{t.kind === 'task' && extra(' and follow-up')}</button>
        </div>
      </div>
      <span className="sr-only">Shortcuts: S start or pause, D done, L not now, B blocked, N after the next task, slash to add a task.</span>
    </article>
  );
}

/** Steps past this card once. With nothing else ready, that would only leave an empty screen. */
async function skipOnce(app: ReturnType<typeof useApp>) {
  const { focus: f } = app.state;
  if (!f.next) return app.toast({ text: 'Nothing else is ready. Pick a time instead and it will come back then.' });
  await app.act('skip', {}, f.current!.id);
}

function Later() {
  const app = useApp();
  const { state: { focus: f }, act } = app;
  const [until, setUntil] = useState<number | null>(null);
  const t = f.current!;
  const go = (options: object) => void act('later', options, t.id);
  return (
    <form className="tray" onSubmit={(e) => { e.preventDefault(); if (until) go({ until }); }}>
      <span className="lead-in">Bring it back</span>
      <button type="button" autoFocus onClick={() => void skipOnce(app)}>After the next task</button><button type="button" onClick={() => go({ preset: '15m' })}>In 15 min</button><button type="button" onClick={() => go({ preset: '1h' })}>In 1 hour</button><button type="button" onClick={() => go({ preset: 'tomorrow' })}>Tomorrow</button>
      <label className="inline">or at <DateTime zone={f.zone} value={until} onChange={setUntil} /></label>{until && <button className="primary">Set</button>}
      {t.kind === 'task' && !t.routineId && <button type="button" onClick={() => void moveTopics(app, [t.id], 'category', t.scenario?.title ?? t.title)}>Put back in {t.category}</button>}
    </form>
  );
}

const splitSteps = (steps: string[]) => { const phases = byPhase(steps); return steps.length > 5 && PHASES.filter((p) => phases[p].length).length > 1; };

/** A short list stays whole. A long one shows a phase at a time, and moves on when that phase is finished. */
function StepList({ steps, split, ticked, tick }: { steps: string[]; split: boolean; ticked: string[]; tick: (step: string) => void }) {
  const [chosen, choose] = useState<Phase | null>(null);
  const all = steps.map((key) => { const phase = PHASES.find((p) => byPhase([key])[p].length)!; return { key, phase, text: byPhase([key])[phase][0]!, on: ticked.includes(key) }; });
  const rows = PHASES.flatMap((p) => all.filter((s) => s.phase === p));
  const next = rows.find((s) => !s.on);
  const live = chosen ?? next?.phase ?? rows.at(-1)!.phase;
  const shown = split ? rows.filter((s) => s.phase === live) : rows;
  const upNext = shown.find((s) => !s.on);
  const done = rows.filter((s) => s.on).length;
  return (
    <div className="steps">
      {split ? <div className="phases" role="group" aria-label="Phase">{PHASES.map((p) => [p, rows.filter((s) => s.phase === p)] as const).filter(([, list]) => list.length).map(([p, list]) => {
        const n = list.filter((s) => s.on).length;
        return <button key={p} aria-pressed={p === live} onClick={() => choose(p)}><span><span>{p}</span><span className="num">{n}/{list.length}</span></span><span className="track" aria-hidden="true"><span style={{ width: `${n / list.length * 100}%` }} /></span></button>;
      })}</div>
        : <div className="progress"><span role="progressbar" aria-label="Steps done" aria-valuemin={0} aria-valuemax={rows.length} aria-valuenow={done}><span style={{ width: `${done / rows.length * 100}%` }} /></span>
          <span className="muted">{done === rows.length ? 'All steps done' : `${done} of ${rows.length} steps`}</span></div>}
      {shown.map((s) => (
        <label key={s.key} className={`step ${s.on ? 'ticked' : ''} ${s === upNext ? 'next' : ''}`}><input type="checkbox" checked={s.on} onChange={() => { if (s === upNext && shown.filter((x) => !x.on).length === 1) choose(null); tick(s.key); }} /><span><Linked text={s.text} /></span></label>
      ))}
    </div>
  );
}

function Blocked() {
  const { state: { focus: f }, act } = useApp();
  const [reason, setReason] = useState('');
  const [prerequisiteId, setPrerequisite] = useState('');
  const [open, setOpen] = useState<{ id: number; title: string }[]>([]);
  useEffect(() => { api('GET', '/queue').then((q) => setOpen([...q.eligible, ...q.excluded])).catch(() => {}); }, []);
  return (
    <form className="tray" onSubmit={(e) => { e.preventDefault(); void act('blocked', { reason: reason || undefined, prerequisiteId: Number(prerequisiteId) || undefined }, f.current!.id); }}>
      <label className="field wide"><span>What is it waiting on?</span><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Schema sign-off from the platform team" /></label>
      {open.length > 0 && <label className="field wide"><span>Or a task that comes first</span>
        <select value={prerequisiteId} onChange={(e) => setPrerequisite(e.target.value)}><option value="">None</option>{open.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>}
      <button className="primary" disabled={!reason.trim() && !prerequisiteId}>Set aside</button>
    </form>
  );
}

function Waiting({ finish }: { finish: (date: string) => void }) {
  const { state: { focus: f } } = useApp();
  const today = localDate(f.now, f.zone);
  const [date, setDate] = useState(addDays(today, 3));
  return (
    <form className="tray" onSubmit={(e) => { e.preventDefault(); finish(date); }}>
      <Field label="Check again on"><input type="date" autoFocus required min={addDays(today, 1)} value={date} onChange={(e) => setDate(e.target.value)} /></Field><button className="primary">Set date</button>
    </form>
  );
}

function Idle() {
  const { state: { focus: f, today }, act } = useApp();
  const at = f.nextRelease && formatWhen(f.nextRelease.at, f.zone);
  const content: Record<string, { title: string; text: string; action?: { label: string; run: () => void } }> = {
    suspended: { title: 'That’s your day', text: `${today.completed} finished, ${today.trackedMinutes} minutes tracked. Unfinished work is back in the queue with its deadlines intact.`, action: { label: 'Resume', run: () => void act('resume') } },
    manual: { title: 'Ready when you are', text: `${f.counts.eligible} tasks are ready.`, action: { label: 'Show the next task', run: () => void act('resume') } },
    skipped: { title: 'Nothing else is ready', text: `You skipped “${f.skipped}”, and it is the only task available.`, action: { label: 'Resume it', run: () => void act('resume') } },
    selection_done: { title: 'Selection finished', text: 'Everything you selected is done.', action: { label: 'Return to full queue', run: () => void act('clear_selection') } },
    waiting: { title: `Clear until ${at}`, text: `“${f.nextRelease?.title}” appears then. Nothing is ready before that.` },
    blocked: { title: 'Everything left is blocked', text: f.blocked.map((b) => `${b.title}: ${b.reason}`).join(' · ') },
    filtered: { title: 'Nothing matches this filter', text: `${f.counts.filtered} open tasks are hidden${f.scope.name ? ` outside ${f.scope.name.replace('/', ' / ')}` : ''}.`, action: { label: 'Show everything', run: () => void act('scope', { scope: {}, maxMinutes: null }) } },
    plan_done: {
      title: 'Today’s plan is done',
      text: `${f.nextRelease && localDate(f.nextRelease.at, f.zone) === f.day.date ? `“${f.nextRelease.title}” is still to come at ${formatWhen(f.nextRelease.at, f.zone, f.now)}. ` : ''}Stop here, or pull something else from the queue.`,
      action: { label: 'Show everything', run: () => void act('scope', { scope: {}, maxMinutes: null }) },
    },
    all_done: {
      title: today.completed ? 'All done' : 'Nothing queued yet',
      text: `${today.completed ? `${today.completed} completed today. ` : ''}${f.counts.shelved ? `${f.counts.shelved} ${f.counts.shelved === 1 ? 'topic is' : 'topics are'} waiting in your categories.` : today.completed ? '' : 'Add a task, a topic or a goal below.'}`,
      ...(f.counts.shelved ? { action: { label: 'Choose topics', run: () => { location.hash = '#/categories'; } } } : {}),
    },
  };
  const c = content[f.state]!;
  return (
    <section className="card idle a-grey">
      <h1>{c.title}</h1><p className="lead">{c.text}</p>
      <div className="actions">
        {c.action && <button className="primary big" onClick={c.action.run}>{c.action.label}</button>}
        {f.state === 'plan_done' && <button className="big" onClick={() => void act('end_day')}>End day</button>}
        {f.scope.day && (f.state === 'blocked' || f.state === 'waiting') && <button className="primary big" onClick={() => void act('scope', { scope: {}, maxMinutes: null })}>Show everything</button>}
        {f.state === 'selection_done' && <button onClick={() => void act('end_day')}>End session</button>}
        {(f.state === 'blocked' || f.state === 'waiting') && <a className="button" href="#/queue">Open the queue</a>}
      </div>
    </section>
  );
}
