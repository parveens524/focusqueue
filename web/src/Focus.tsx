import { useEffect, useState } from 'react';
import { api, type Follow, type State } from './api.ts';
import { DateTime, Dialog, Field, FollowSelect, formatDate, formatWhen, LinkOrText, place, PriorityBadge, safeLink, useApp } from './ui.tsx';
import { addDays, localDate } from '../../server/time.ts';

export function Focus() {
  const { state: { focus: f }, act } = useApp();
  return (
    <>
      <Scope />
      {f.notice && <p className="banner">{f.notice} <button className="link" onClick={() => void act('dismiss_notice')}>Dismiss</button></p>}
      {f.hiddenDeadlines.length > 0 && (
        <p className="banner warn">Hidden by this filter: “{f.hiddenDeadlines[0]!.title}” {f.hiddenDeadlines[0]!.overdue ? 'is overdue' : `is due at ${formatWhen(f.hiddenDeadlines[0]!.dueAt, f.zone)}`}
          {f.hiddenDeadlines.length > 1 && `, and ${f.hiddenDeadlines.length - 1} more`}. <button className="link" onClick={() => void act('scope', { scope: {}, maxMinutes: null })}>Show all</button></p>
      )}
      {f.current ? <Card key={f.current.id} /> : <Idle />}
    </>
  );
}

function Scope() {
  const { state: { focus: f }, act } = useApp();
  if (f.selection) {
    return <p className="scope">Your selection · {f.selection.remaining} of {f.selection.total} left · {f.selection.minutes} min <button className="link" onClick={() => void act('clear_selection')}>Return to full queue</button></p>;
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
  // The server's figure is a snapshot; add the seconds since it was taken.
  const tracked = t.trackedMs + (t.running ? Math.max(0, now - f.now) : 0);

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
    <article className="card" aria-labelledby="current-title">
      <p className="eyebrow">{place(t.area, t.category)}{t.estimate && <span> · {t.estimate} min estimate</span>}{t.goal && <span> · {t.goal}</span>}</p>
      <h1 id="current-title">{t.title}</h1>
      {t.scenario && t.scenario.cards > 1 && (
        <p className="muted">{t.scenario.title} · {t.partTitle ? `Part ${t.partIndex}, ${t.partTitle}` : `Card ${t.scenario.done + 1} of ${t.scenario.cards}`} · {t.scenario.remainingMinutes} min remaining</p>
      )}
      {t.review && <p className="muted">Reviewing “{t.review.source}” · {t.review.passed}/{t.review.rounds} rounds passed</p>}
      {t.description && <p className="lead">{t.description}</p>}
      {t.sourceUrl && safeLink(t.sourceUrl) && <p><a href={safeLink(t.sourceUrl)!} target="_blank" rel="noreferrer noopener">Open the article</a></p>}
      {t.checklist.length > 0 && <ol className="steps">{t.checklist.map((s) => <li key={s}>{s}</li>)}</ol>}
      {t.scenario?.earlier.map((e) => (
        <details key={e.title} open><summary>From “{e.title}”</summary><p className="pre">{e.notes}</p>{e.artifact && <p><LinkOrText value={e.artifact} /></p>}</details>
      ))}
      {t.doneWhen && <p className="done-when"><strong>Done when</strong> {t.doneWhen}</p>}
      {t.dueAt && <p className="muted">Due {formatWhen(t.dueAt, f.zone)}</p>}
      <p className="why"><strong>Why now?</strong> {t.reason}{t.relevance && ` ${t.relevance}`}</p>

      {f.urgent && <p className="banner warn">Urgent: “{f.urgent.title}”. {f.urgent.reason} <button className="link" onClick={() => void act('choose', { confirm: true }, f.urgent!.id)}>Switch now</button></p>}
      {t.interruption && (
        <p className="banner warn">FocusQueue was closed or asleep from {formatWhen(t.interruption.from, f.zone)} to {formatWhen(t.interruption.to, f.zone)}. Count that time?{' '}
          <button className="link" onClick={() => void act('resolve_gap', { count: true })}>Count it</button> <button className="link" onClick={() => void act('resolve_gap', { count: false })}>Leave it out</button></p>
      )}

      <div className="actions">
        <button className={t.running ? '' : 'primary'} disabled={busy} onClick={() => void act(t.running ? 'pause' : 'start', {}, t.id)}>{t.running ? 'Pause' : tracked ? 'Continue' : 'Start'}</button>
        {t.kind !== 'review' && <button className={t.running ? 'primary' : ''} disabled={busy} onClick={() => void finish()}>Done</button>}
        {t.kind === 'followup' && <button disabled={busy} onClick={() => setPanel('waiting')}>Still waiting</button>}
        <button className="quiet" onClick={() => setPanel('later')}>Later</button>
        <button className="quiet" onClick={() => setPanel('blocked')}>Blocked</button>
        <button className="quiet" disabled={busy} onClick={() => void act('skip', {}, t.id)}>Skip once</button>
        <a className="button quiet" href="#/queue">Choose another</a>
        {(t.running || tracked > 0) && <span className="timer" role="timer" aria-label="Time tracked">{clock(tracked)}</span>}
      </div>

      {t.kind === 'review' && (
        <section className="recall" aria-label="Record this review">
          <p>Answer from memory first. How did it go?</p>
          <div className="actions">
            <button className="primary" disabled={busy} onClick={() => void finish({ outcome: 'recalled' })}>Recalled independently</button>
            <button disabled={busy} onClick={() => void finish({ outcome: 'helped' })}>Needed help</button>
            <button disabled={busy} onClick={() => void finish({ outcome: 'failed' })}>Could not recall</button>
          </div>
          {revealed ? <div className="reveal"><p className="pre">{t.review?.sourceNotes || 'You saved no notes on the original.'}</p>{t.review?.sourceArtifact && <LinkOrText value={t.review.sourceArtifact} />}</div>
            : <button className="link" onClick={() => setRevealed(true)}>Reveal notes</button>}
        </section>
      )}

      <details className="more">
        <summary>Notes{t.kind === 'task' && ' and follow-up'}</summary>
        <Field label="Notes"><textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} /></Field>
        {t.kind === 'task' && <>
          <Field label="Link to a diagram or file"><input value={artifact} onChange={(e) => setArtifact(e.target.value)} onBlur={saveNotes} /></Field>
          <div className="field"><span>After completion</span><FollowSelect value={follow ?? t.follow} onChange={setFollow} /></div>
        </>}
      </details>
      <p className="end"><button className="link muted" onClick={() => void act('end_day')}>End day</button></p>
      {panel === 'later' && <Later onClose={() => setPanel(null)} />}
      {panel === 'blocked' && <Blocked onClose={() => setPanel(null)} />}
      {panel === 'waiting' && <Waiting onClose={() => setPanel(null)} finish={(date) => void finish({ outcome: 'waiting', date })} />}
      <span className="sr-only">Shortcuts: S start or pause, D done, L later, B blocked, N skip, slash to capture.</span>
      {t.priority && <PriorityBadge value={t.priority} />}
    </article>
  );
}

function Later({ onClose }: { onClose: () => void }) {
  const { state: { focus: f }, act } = useApp();
  const [until, setUntil] = useState<number | null>(null);
  const go = (options: object) => { onClose(); void act('later', options, f.current!.id); };
  return (
    <Dialog title="Bring this back" onClose={onClose}>
      <div className="actions">
        <button autoFocus onClick={() => go({ preset: '15m' })}>In 15 minutes</button><button onClick={() => go({ preset: '1h' })}>In an hour</button><button onClick={() => go({ preset: 'tomorrow' })}>Tomorrow morning</button>
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (until) go({ until }); }}>
        <Field label="At a set time"><DateTime zone={f.zone} value={until} onChange={setUntil} /></Field><button disabled={!until}>Set</button>
      </form>
    </Dialog>
  );
}

function Blocked({ onClose }: { onClose: () => void }) {
  const { state: { focus: f }, act } = useApp();
  const [reason, setReason] = useState('');
  const [prerequisiteId, setPrerequisite] = useState('');
  const [open, setOpen] = useState<{ id: number; title: string }[]>([]);
  useEffect(() => { api('GET', '/queue').then((q) => setOpen([...q.eligible, ...q.excluded])).catch(() => {}); }, []);
  return (
    <Dialog title="What is blocking this?" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); onClose(); void act('blocked', { reason: reason || undefined, prerequisiteId: Number(prerequisiteId) || undefined }, f.current!.id); }}>
        <Field label="Reason"><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label="Or another task that must finish first" hint="It unblocks by itself when that task is done.">
          <select value={prerequisiteId} onChange={(e) => setPrerequisite(e.target.value)}><option value="">None</option>{open.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>
        </Field>
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!reason.trim() && !prerequisiteId}>Mark blocked</button></div>
      </form>
    </Dialog>
  );
}

function Waiting({ onClose, finish }: { onClose: () => void; finish: (date: string) => void }) {
  const { state: { focus: f } } = useApp();
  const today = localDate(f.now, f.zone);
  const [date, setDate] = useState(addDays(today, 3));
  return (
    <Dialog title="When should this come back?" onClose={onClose}>
      <form className="row" onSubmit={(e) => { e.preventDefault(); onClose(); finish(date); }}>
        <Field label="Date"><input type="date" required min={addDays(today, 1)} value={date} onChange={(e) => setDate(e.target.value)} /></Field><button className="primary">Set date</button>
      </form>
    </Dialog>
  );
}

function Idle() {
  const { state: { focus: f, today }, act } = useApp();
  const at = f.nextRelease && formatWhen(f.nextRelease.at, f.zone);
  const content: Record<string, { title: string; text: string; action?: { label: string; run: () => void } }> = {
    suspended: { title: 'Day ended', text: `${today.completed} completed · ${today.trackedMinutes} minutes tracked. Unfinished work is back in the queue.`, action: { label: 'Resume', run: () => void act('resume') } },
    manual: { title: 'Ready when you are', text: `${f.counts.eligible} tasks are ready.`, action: { label: 'Show the next task', run: () => void act('resume') } },
    skipped: { title: 'Nothing else is ready', text: `You skipped “${f.skipped}”, and it is the only task available.`, action: { label: 'Resume it', run: () => void act('resume') } },
    selection_done: { title: 'Selection finished', text: 'Everything you selected is done.', action: { label: 'Return to full queue', run: () => void act('clear_selection') } },
    waiting: { title: `Next at ${at}`, text: `“${f.nextRelease?.title}” appears then. Nothing is ready before that.` },
    blocked: { title: 'Everything left is blocked', text: f.blocked.map((b) => `${b.title}: ${b.reason}`).join(' · ') },
    filtered: { title: 'Nothing matches this filter', text: `${f.counts.filtered} open tasks are hidden${f.scope.name ? ` outside ${f.scope.name.replace('/', ' / ')}` : ''}.`, action: { label: 'Show everything', run: () => void act('scope', { scope: {}, maxMinutes: null }) } },
    all_done: { title: today.completed ? 'All done' : 'Nothing queued yet', text: today.completed ? `${today.completed} completed today.` : 'Type a task above, or describe a goal such as “Give me 12 systems to design”.' },
  };
  const c = content[f.state]!;
  return (
    <section className="card idle">
      <h1>{c.title}</h1><p className="lead">{c.text}</p>
      <div className="actions">
        {c.action && <button className="primary" onClick={c.action.run}>{c.action.label}</button>}
        {f.state === 'selection_done' && <button onClick={() => void act('end_day')}>End session</button>}
        {f.state === 'blocked' && <a className="button" href="#/queue">Open the queue</a>}
      </div>
    </section>
  );
}
