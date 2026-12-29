import { useCallback, useEffect, useState } from 'react';
import { api, newId, type Review, type State } from './api.ts';
import { CategorySelect, Dialog, Empty, Field, formatDate, FollowSelect, useApp } from './ui.tsx';

const FILTERS = { all: 'All', due: 'Due today', overdue: 'Overdue', practice: 'Needs practice', never: 'Never attempted', upcoming: 'Upcoming', completed: 'Completed series', stopped: 'Stopped' } as const;
const OUTCOME = { recalled: 'recalled independently', helped: 'needed help', failed: 'could not recall' } as const;

export function Reviews() {
  const app = useApp();
  const [list, setList] = useState<Review[] | null>(null);
  const [filter, setFilter] = useState<keyof typeof FILTERS>('all');
  const [categoryId, setCategory] = useState<number | null>(null);
  const load = useCallback(async () => { const r = await app.attempt(() => api('GET', `/reviews${categoryId ? `?categoryId=${categoryId}` : ''}`)); if (r) setList(r.reviews); },
    // eslint-disable-next-line
    [categoryId]);
  useEffect(() => { void load(); }, [load, app.state.focus.revision]);
  if (!list) return <Empty>Loading…</Empty>;
  const match = (r: Review, f: keyof typeof FILTERS) => f === 'all' || r.states.includes(f as never);
  const shown = list.filter((r) => match(r, filter));
  return (
    <>
      <div className="head"><h1>Reviews</h1><a href="#/queue">Back to queue</a></div>
      <div className="tabs" role="group" aria-label="Filter reviews">{(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((f) => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{FILTERS[f]} <span className="muted">{list.filter((r) => match(r, f)).length}</span></button>)}</div>
      <div className="filters"><CategorySelect value={categoryId} empty="Any category" onChange={setCategory} /></div>
      {shown.length === 0 ? <Empty>{list.length ? 'No reviews match this filter.' : 'Finish a learning task and its first review appears here.'}</Empty>
        : <ul className="list">{shown.map((r) => <Entry key={r.id} r={r} reload={load} />)}</ul>}
    </>
  );
}

function Entry({ r, reload }: { r: Review; reload: () => Promise<void> }) {
  const app = useApp();
  const [recording, setRecording] = useState(false);
  const patch = (body: object) => app.attempt(async () => {
    const s = await api<State>('PATCH', `/tasks/${r.taskId}/follow-up`, body);
    app.setState({ focus: s.focus, today: s.today });
    await reload();
  });
  const live = r.status === 'active';
  const ready = r.nextTask && (r.states.includes('due') || r.states.includes('overdue'));
  return (
    <li className="item block">
      <div className="row between"><strong>{r.title}</strong>
        <span className="inline">{r.states.filter((s) => s !== 'never').map((s) => <span key={s} className={`badge s-${s}`}>{s === 'practice' ? 'Needs practice' : s === 'due' ? 'Due today' : s[0]!.toUpperCase() + s.slice(1)}</span>)}</span></div>
      <p className="small muted">{r.category.replace('/', ' / ')}{r.originalDone && ` · Original done ${formatDate(r.originalDone)}`}
        {r.lastAttempt ? ` · Last attempted ${formatDate(r.lastAttempt.date)}, ${OUTCOME[r.lastAttempt.outcome]}` : r.mode === 'series' && ' · Never attempted'}
        {r.lastRecalled && ` · Last recalled ${formatDate(r.lastRecalled)}`}</p>
      <p>{r.mode === 'series' ? <><progress max={r.rounds} value={r.passed} aria-label="Rounds passed" /> {r.passed}/{r.rounds} rounds passed</> : `One follow-up, ${r.status === 'completed' ? 'completed' : 'pending'}`}{r.nextDue && ` · next due ${formatDate(r.nextDue)}`}</p>
      {r.prompt && <p className="done-when">{r.prompt}</p>}
      <div className="row">
        {ready && <button className="primary" onClick={() => setRecording(true)}>Record a review</button>}
        {live && r.nextTask && <label className="inline small">Move to <input type="date" value={r.nextDue ?? ''} onChange={(e) => e.target.value && void patch({ date: e.target.value })} /></label>}
        {live && <button className="quiet" onClick={() => void patch({ stop: true })}>Stop {r.mode === 'series' ? 'series' : 'follow-up'}</button>}
        {(r.status === 'completed' || r.status === 'stopped') && <button onClick={() => void patch({ again: true })}>Review again</button>}
      </div>
      <details><summary>Dates and history</summary>
        {live && r.mode === 'series' && <div className="field"><span>Schedule</span><FollowSelect value={{ mode: 'series', gaps: r.gaps }} onChange={(follow) => follow?.mode === 'series' && void patch({ follow })} /></div>}
        {r.projected.length > 0 && <p className="small">If each review succeeds on time: {r.projected.map((p) => formatDate(p.date)).join(', ')}</p>}
        <ul className="small">{r.history.map((h) => <li key={h.id}>{formatDate(h.date)}: round {h.round}, {OUTCOME[h.outcome]}{h.due && h.due !== h.date && ` (was due ${formatDate(h.due)})`}{h.notes && ` · ${h.notes}`}</li>)}</ul>
      </details>
      {recording && <Record r={r} onClose={() => { setRecording(false); void reload(); }} />}
    </li>
  );
}

function Record({ r, onClose }: { r: Review; onClose: () => void }) {
  const app = useApp();
  const [notes, setNotes] = useState('');
  const [revealed, setRevealed] = useState(false);
  const t = r.nextTask!;
  const save = async (outcome: string) => {
    if (r.mode === 'one') { if (await app.act('choose', {}, t.id)) location.hash = '#/'; return; }
    const isCurrent = app.state.focus.current?.id === t.id;
    await app.attempt(async () => {
      const s = await api<State>('POST', `/reviews/${t.id}/attempt`, { outcome, notes, revision: isCurrent ? app.state.focus.revision : t.revision, commandId: newId() });
      app.setState({ focus: s.focus, today: s.today });
    });
    onClose();
  };
  return (
    <Dialog title={r.title} onClose={onClose}>
      <p className="lead">{r.prompt ?? 'What happened?'}</p>
      {r.mode === 'one' ? <button className="primary" onClick={() => void save('')}>Open this follow-up</button> : <>
        <Field label="Your answer (optional)"><textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        {revealed ? <p className="pre reveal">{r.sourceNotes || 'You saved no notes on the original.'}</p> : <button className="link" onClick={() => setRevealed(true)}>Reveal notes</button>}
        <div className="actions"><button className="primary" onClick={() => void save('recalled')}>Recalled independently</button><button onClick={() => void save('helped')}>Needed help</button><button onClick={() => void save('failed')}>Could not recall</button></div>
      </>}
    </Dialog>
  );
}
