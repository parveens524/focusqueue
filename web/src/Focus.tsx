import { useEffect, useState } from 'react';
import { api, type DailyView, type DayView, type Follow, type Interview, type State } from './api.ts';
import { DateTime, Dot, Field, FollowSelect, formatDate, formatWhen, LinkOrText, place, safeLink, useApp } from './ui.tsx';
import { addDays, DAY, localDate, MINUTE } from '../../server/time.ts';

export function Focus() {
  const { state: { focus: f }, act } = useApp();
  return (
    <>
      <Scope />
      {f.notice && <p className="banner">{f.notice} <button className="link" onClick={() => void act('dismiss_notice')}>Dismiss</button></p>}
      <HiddenDeadlines />
      <div className="focus-cols">
        {f.current ? <Card key={f.current.id} /> : <Idle />}
        {!f.current?.running && <Rail />}
      </div>
    </>
  );
}

export function HiddenDeadlines() {
  const { state: { focus: f }, act } = useApp();
  const first = f.hiddenDeadlines[0];
  if (!first) return null;
  return (
    <p className="banner warn">Hidden by this filter: “{first.title}” {first.overdue ? 'is overdue' : `is due at ${formatWhen(first.dueAt, f.zone)}`}
      {f.hiddenDeadlines.length > 1 && `, and ${f.hiddenDeadlines.length - 1} more`}. <button className="link" onClick={() => void act('scope', { scope: {}, maxMinutes: null })}>Show everything</button></p>
  );
}

/** What is behind you, what is now and what is fixed later today. Hidden while the timer runs. */
function Rail() {
  const { state: { focus: f } } = useApp();
  const [data, setData] = useState<{ day: DayView; daily: DailyView; interviews: Interview[] } | null>(null);
  useEffect(() => {
    let stale = false;
    Promise.all([api<DayView>('GET', '/history'), api<DailyView>('GET', '/daily-plan'), api('GET', '/interviews')])
      .then(([day, daily, i]) => { if (!stale) setData({ day, daily, interviews: i.interviews }); }).catch(() => {});
    return () => { stale = true; };
  }, [f.revision]);
  if (!data) return <aside className="rail" aria-label="Your day" />;
  const { day, daily } = data;
  const past = [...day.completed, ...day.followups, ...day.reviews].sort((a, b) => a.at - b.at).slice(-4);
  const later = f.nextRelease && localDate(f.nextRelease.at, f.zone) === day.date ? f.nextRelease : null;
  const interview = data.interviews.find((i) => i.status === 'confirmed' && i.startAt && i.startAt > f.now);
  return (
    <aside className="rail" aria-label="Your day">
      <section><h2>Your day</h2>
        {past.length + (f.current ? 1 : 0) + (later ? 1 : 0) === 0 ? <p className="muted">Finished work appears here.</p> : (
          <ol className="trail">
            {past.map((e, n) => <li key={n}><span>{e.time}</span><span>{e.title}</span></li>)}
            {f.current && <li className="current"><span>Now</span><span>{f.current.title}</span></li>}
            {later && <li><span>{formatWhen(later.at, f.zone, f.now)}</span><span>{later.title}</span></li>}
          </ol>
        )}
      </section>
      {daily.slots.length > 0 && <section><h2>Daily targets</h2>
        <ul className="targets">{daily.slots.map((s) => <li key={s.id}><strong>{s.label}</strong>{s.status === 'needs_definition' ? <a href="#/settings/daily">Define it</a> : <span>{s.status === 'done' ? 'Done' : s.status === 'deferred' ? 'Deferred' : `${s.minutes} min`}</span>}</li>)}</ul>
      </section>}
      {interview && <section><h2>Next interview</h2>
        <p>{[interview.round || 'Interview', interview.company].filter(Boolean).join(' at ')}, {formatWhen(interview.startAt!, f.zone, f.now)}</p>
        <p className="muted">{interview.competencies.length > 0 && `${interview.competencies.join(', ')}. `}{interview.startAt! - f.now <= 7 * DAY ? 'Matching tasks move up until it starts.' : 'Matching tasks move up in the week before it.'}</p>
      </section>}
    </aside>
  );
}

function Scope() {
  const { state: { focus: f }, act } = useApp();
  if (f.selection) {
    return <p className="scope">Your selection: {f.selection.remaining} of {f.selection.total} left, {f.selection.minutes} min <button className="link" onClick={() => void act('clear_selection')}>Return to full queue</button></p>;
  }
  if (!f.scope.name && !f.scope.maxMinutes) return null;
  return <p className="scope">Showing {[f.scope.name?.replace('/', ' / '), f.scope.maxMinutes && `up to ${f.scope.maxMinutes} min`].filter(Boolean).join(', ')} <button className="link" onClick={() => void act('scope', { scope: {}, maxMinutes: null })}>Show everything</button></p>;
}

function useClock(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** Ticked steps are a convenience for the card in front of you, so they stay in this browser. */
function useTicks(taskId: number): [number[], (n: number) => void] {
  const KEY = 'focusqueue-steps';
  const [ticked, setTicked] = useState<number[]>(() => { try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return s[taskId] ?? []; } catch { return []; } });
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
  const [panel, setPanel] = useState<'later' | 'blocked' | 'waiting' | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [ticked, tick] = useTicks(t.id);
  const toggle = (p: typeof panel) => setPanel(panel === p ? null : p);
  // The server's figure is a snapshot; add the seconds since it was taken.
  const tracked = t.trackedMs + (t.running ? Math.max(0, now - f.now) : 0);

  const spent = tracked / MINUTE;
  const left = t.estimate ? t.estimate - spent : 0;
  const pace = !t.estimate ? 'No estimate' : !tracked ? `${t.estimate} min estimate` : left >= 0 ? `${Math.ceil(left)} of ${t.estimate} min left` : `${Math.ceil(-left)} min over the estimate`;
  const segments = Math.min(t.estimate ?? 0, 60);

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
      else if (k === 'n') void act('skip', {}, t.id);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <article className={`card ${t.running ? 'running' : ''}`} aria-labelledby="current-title">
      <div className="card-top"><span className="place"><Dot area={t.area} />{place(t.area, t.category)}</span><span className="muted">{t.reason}</span></div>
      <div className="head-text">
        <h1 id="current-title">{t.title}</h1>
        {t.description && <p className="lead">{t.description}</p>}
        {t.relevance && <p className="muted">{t.relevance}</p>}
        {t.scenario && t.scenario.cards > 1 && (
          <p className="muted">{t.scenario.title}, {t.partTitle ? `part ${t.partIndex}: ${t.partTitle}` : `card ${t.scenario.done + 1} of ${t.scenario.cards}`}. {t.scenario.remainingMinutes} min remaining.</p>
        )}
        {t.review && <p className="muted">Reviewing “{t.review.source}”, {t.review.passed} of {t.review.rounds} rounds passed.</p>}
        {t.dueAt && <p className="muted">Due {formatWhen(t.dueAt, f.zone)}</p>}
        {t.sourceUrl && safeLink(t.sourceUrl) && <p><a href={safeLink(t.sourceUrl)!} target="_blank" rel="noreferrer noopener">Open the article</a></p>}
      </div>

      <div>
        <div className="card-top"><span className="clock" role="timer" aria-label="Time tracked">{clock(tracked)}</span><span className="muted">{pace}</span></div>
        {segments > 0 && <div className="ticks" aria-hidden="true">{Array.from({ length: segments }, (_, i) => <span key={i} className={i < spent * (segments / t.estimate!) ? 'on' : ''} />)}</div>}
      </div>

      {f.urgent && <p className="banner warn">Urgent: “{f.urgent.title}”. {f.urgent.reason} <button className="link" onClick={() => void act('choose', { confirm: true }, f.urgent!.id)}>Switch now</button></p>}
      {t.interruption && (
        <p className="banner warn">FocusQueue was closed or asleep from {formatWhen(t.interruption.from, f.zone)} to {formatWhen(t.interruption.to, f.zone)}. Count that time?{' '}
          <button className="link" onClick={() => void act('resolve_gap', { count: true })}>Count it</button> <button className="link" onClick={() => void act('resolve_gap', { count: false })}>Leave it out</button></p>
      )}

      {(t.doneWhen || t.checklist.length > 0 || t.kind === 'review') && <div className="two">
        {t.doneWhen && <div><h2>Done when</h2><p className="muted">{t.doneWhen}</p></div>}
        {t.checklist.length > 0 && <div>{t.checklist.map((s, n) => <label key={n} className={`step ${ticked.includes(n) ? 'ticked' : ''}`}><input type="checkbox" checked={ticked.includes(n)} onChange={() => tick(n)} />{s}</label>)}</div>}
        {t.kind === 'review' && <div className="stackish">
          {revealed ? <><h2>Your earlier notes</h2><p className="muted pre">{t.review?.sourceNotes || 'You saved no notes on the original.'}</p>{t.review?.sourceArtifact && <LinkOrText value={t.review.sourceArtifact} />}</>
            : <><button onClick={() => setRevealed(true)}>Reveal my earlier notes</button><span className="muted">Try it from memory first.</span></>}
        </div>}
      </div>}
      {t.scenario?.earlier.map((e) => (
        <details key={e.title} open><summary>From “{e.title}”</summary><p className="pre muted">{e.notes}</p>{e.artifact && <p><LinkOrText value={e.artifact} /></p>}</details>
      ))}

      <div className="actions">
        <button className="primary big" disabled={busy} onClick={() => { setPanel(null); void act(t.running ? 'pause' : 'start', {}, t.id); }}>{t.running ? 'Pause' : tracked ? 'Resume' : 'Start'}</button>
        {t.kind !== 'review' ? <button className="lime big" disabled={busy} onClick={() => void finish()}>Done</button> : <>
          <button className="lime big" disabled={busy} onClick={() => void finish({ outcome: 'recalled' })}>Recalled it alone</button>
          <button className="big" disabled={busy} onClick={() => void finish({ outcome: 'helped' })}>Needed help</button>
          <button className="big" disabled={busy} onClick={() => void finish({ outcome: 'failed' })}>Could not recall</button>
        </>}
        <div className="push">
          {t.kind === 'followup' && <button className="quiet" aria-expanded={panel === 'waiting'} onClick={() => toggle('waiting')}>Still waiting</button>}
          <button className="quiet" aria-expanded={panel === 'later'} onClick={() => toggle('later')}>Later</button>
          <button className="quiet" aria-expanded={panel === 'blocked'} onClick={() => toggle('blocked')}>Blocked</button>
          <button className="quiet" disabled={busy} onClick={() => void act('skip', {}, t.id)}>Skip once</button>
          <a className="button quiet" href="#/queue">Choose another</a>
        </div>
      </div>
      <div className={panel ? '' : 'sr-only'} onKeyDown={(e) => { if (e.key === 'Escape') setPanel(null); }}>
        {panel === 'later' && <Later />}
        {panel === 'blocked' && <Blocked />}
        {panel === 'waiting' && <Waiting finish={(date) => void finish({ outcome: 'waiting', date })} />}
      </div>

      <div className="after">
        {t.kind === 'task' && <div className="row"><strong>After completion</strong><FollowSelect chips value={follow ?? t.follow} onChange={setFollow} /></div>}
        <Field label="Notes"><textarea rows={2} placeholder="Saved with this task" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} /></Field>
        {t.kind === 'task' && <details open={!!t.artifact}><summary>Link a diagram or file</summary><input aria-label="Link to a diagram or file" value={artifact} onChange={(e) => setArtifact(e.target.value)} onBlur={saveNotes} /></details>}
      </div>
      <span className="sr-only">Shortcuts: S start or pause, D done, L later, B blocked, N skip, slash to add a task.</span>
    </article>
  );
}

function Later() {
  const { state: { focus: f }, act } = useApp();
  const [until, setUntil] = useState<number | null>(null);
  const go = (options: object) => void act('later', options, f.current!.id);
  return (
    <form className="tray" onSubmit={(e) => { e.preventDefault(); if (until) go({ until }); }}>
      <strong>Bring it back</strong>
      <button type="button" autoFocus onClick={() => go({ preset: '15m' })}>In 15 minutes</button><button type="button" onClick={() => go({ preset: '1h' })}>In an hour</button><button type="button" onClick={() => go({ preset: 'tomorrow' })}>Tomorrow morning</button>
      <label className="inline">or at <DateTime zone={f.zone} value={until} onChange={setUntil} /></label>{until && <button className="lime">Set</button>}
    </form>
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
      <button className="lime" disabled={!reason.trim() && !prerequisiteId}>Set aside as blocked</button>
    </form>
  );
}

function Waiting({ finish }: { finish: (date: string) => void }) {
  const { state: { focus: f } } = useApp();
  const today = localDate(f.now, f.zone);
  const [date, setDate] = useState(addDays(today, 3));
  return (
    <form className="tray" onSubmit={(e) => { e.preventDefault(); finish(date); }}>
      <Field label="Check again on"><input type="date" autoFocus required min={addDays(today, 1)} value={date} onChange={(e) => setDate(e.target.value)} /></Field><button className="lime">Set date</button>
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
    all_done: { title: today.completed ? 'All done' : 'Nothing queued yet', text: today.completed ? `${today.completed} completed today.` : 'Add a task, a topic or a goal below.' },
  };
  const c = content[f.state]!;
  return (
    <section className="card idle">
      <h1>{c.title}</h1><p className="lead">{c.text}</p>
      <div className="actions">
        {c.action && <button className="primary big" onClick={c.action.run}>{c.action.label}</button>}
        {f.state === 'selection_done' && <button onClick={() => void act('end_day')}>End session</button>}
        {(f.state === 'blocked' || f.state === 'waiting') && <a className="button" href="#/queue">Open the queue</a>}
      </div>
    </section>
  );
}
