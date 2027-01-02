import { useCallback, useEffect, useState } from 'react';
import { api, type DailyView, type DayView, type HistoryItem } from './api.ts';
import { TaskDialog } from './Editor.tsx';
import { CategorySelect, Dot, Empty, formatDate, formatWhen, useApp } from './ui.tsx';
import { addDays, humanDuration, localDate, MINUTE } from '../../server/time.ts';

const SLOT: Record<string, string> = { planned: 'Planned', done: 'Done', deferred: 'Deferred', empty: 'Open', needs_definition: 'Needs a definition', missed: 'Missed' };
const OUTCOME: Record<string, string> = { recalled: 'Recalled', helped: 'Needed help', failed: 'Could not recall' };

export function Today() {
  const app = useApp();
  const [date, setDate] = useState('');
  const [categoryId, setCategory] = useState<number | null>(null);
  const [areaId, setArea] = useState('');
  const [goalId, setGoal] = useState('');
  const [day, setDay] = useState<DayView | null>(null);
  const [daily, setDaily] = useState<DailyView | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [from, setFrom] = useState('');
  const query = new URLSearchParams({ ...(categoryId ? { categoryId: String(categoryId) } : {}), ...(areaId ? { areaId } : {}), ...(goalId ? { goalId } : {}) }).toString();
  const load = useCallback(async () => {
    const r = await app.attempt(() => api<DayView>('GET', `/history?${query}${date ? `&date=${date}` : ''}`));
    if (r) setDay(r);
    if (!date) { const p = await app.attempt(() => api<DailyView>('POST', '/daily-plan/reconcile')); if (p) setDaily(p); }
    // eslint-disable-next-line
  }, [date, query]);
  useEffect(() => { void load(); }, [load, app.state.focus.revision]);
  if (!day) return <Empty>Loading…</Empty>;

  const yesterday = addDays(localDate(app.state.focus.now, app.state.focus.zone), -1);
  const go = (n: number) => setDate(addDays(day.date, n));
  const r = day.reviewSummary;
  const t = day.totals;
  const undo = async (i: HistoryItem) => { if (i.taskId && await app.act('reopen', {}, i.taskId)) void load(); };
  const log = [...day.completed.map((i) => ({ ...i, type: '' })), ...day.followups.map((i) => ({ ...i, type: 'follow-up' })), ...day.reviews.map((i) => ({ ...i, type: 'review' }))].sort((a, b) => a.at - b.at);
  const time = Map.groupBy(day.sessions.filter((s) => s.minutes > 0), (s) => s.category);
  const bars = [...time].map(([name, s]) => ({ name, minutes: s.reduce((n, x) => n + x.minutes, 0) })).sort((a, b) => b.minutes - a.minutes);
  const short = (path: string) => path.split('/').at(-1);
  const aside = (title: string, items: HistoryItem[]) => items.length > 0 && (
    <section><h2>{title}</h2>{items.map((i, n) => <div key={n}>{i.taskId ? <button className="title" onClick={() => setOpen(i.taskId)}>{i.title}</button> : i.title}<p className="muted">{[i.time, i.reason].filter(Boolean).join(', ')}</p></div>)}</section>
  );
  const exportLink = (format: string) => `/api/history/export?from=${from || day.date}&to=${day.date}&format=${format}${query ? `&${query}` : ''}`;

  return (
    <>
      <div className="head">
        <div><h1>{day.isToday ? 'Today' : day.date === yesterday ? 'Yesterday' : formatDate(day.date)}</h1><p className="muted">{t.completed + t.followups + t.attempts} finished, {t.trackedMinutes} minutes tracked</p></div>
        <div className="inline">
          <div className="segments" role="group" aria-label="Day"><button aria-pressed={day.isToday} onClick={() => setDate('')}>Today</button><button aria-pressed={day.date === yesterday} onClick={() => setDate(yesterday)}>Yesterday</button></div>
          <button className="quiet" aria-label="Previous day" onClick={() => go(-1)}>←</button><input type="date" aria-label="Date" value={day.date} onChange={(e) => e.target.value && setDate(e.target.value)} /><button className="quiet" aria-label="Next day" onClick={() => go(1)}>→</button>
        </div>
      </div>
      {(r.due > 0 || r.overdue > 0) && <p className="quote">{r.due} review{r.due === 1 ? '' : 's'} due, {r.attempted} attempted, {r.recalled} recalled independently, {r.untouched} untouched{r.overdue > 0 && `. ${r.overdue} carried over from earlier`}. <a href="#/reviews">Open reviews</a></p>}
      {day.isToday && daily && daily.crunch && (
        <section className="panel">
          <h2>{daily.crunch.label}: {humanDuration(daily.crunch.minutes * MINUTE)} left to prepare</h2>
          {daily.crunch.fits.length > 0 && <p>Fits: {daily.crunch.fits.map((x) => x.title).join(', ')}</p>}
          {daily.crunch.deferred.length > 0 && <ul className="small">{daily.crunch.deferred.map((x) => <li key={x.id}>{x.title}: {x.reason}</li>)}</ul>}
          {daily.crunch.atRisk.length > 0 && <p className="warn-text">Deadlines at risk: {daily.crunch.atRisk.map((x) => `${x.title} (${formatWhen(x.dueAt, day.zone)})`).join(', ')}</p>}
        </section>
      )}
      <div className="cols">
        <div className="sheet">
          {log.length === 0 ? <Empty>Nothing finished {day.isToday ? 'yet today' : 'on this day'}.</Empty> : <ol className="list">{log.map((i, n) => (
            <li key={n} className="item log"><time>{i.time}</time>
              <div className="grow">{i.taskId ? <button className="title" onClick={() => setOpen(i.taskId)}>{i.title}</button> : <strong>{i.title}</strong>}
                <p className="muted">{[short(i.category), i.type, i.outcome && OUTCOME[i.outcome]].filter(Boolean).join(', ')}</p>{i.notes && <p className="small pre">{i.notes}</p>}</div>
              <span className="num">{i.minutes === null ? 'Untracked' : `${i.minutes} min`}</span>
              {i.taskId && i.status === 'done' && <button className="link" aria-label={`Undo ${i.title}`} onClick={() => void undo(i)}>Undo</button>}</li>
          ))}</ol>}
        </div>
        <div className="side">
          {bars.length > 0 && <><h2>Where the time went</h2>{bars.map((b) => (
            <div key={b.name}><div className="row between"><span>{short(b.name)}</span><span className="num">{b.minutes} min</span></div><div className="bar"><div style={{ width: `${(b.minutes / bars[0]!.minutes) * 100}%` }}><Dot area={b.name.split('/')[0]!} /></div></div></div>
          ))}</>}
          {day.isToday && daily && daily.slots.length > 0 && <section><h2>Daily targets</h2>
            <ul className="list">{daily.slots.map((s) => (
              <li key={s.id} className="item"><div className="grow"><strong>{s.kind === 'reading' ? <a href="#/blogs">{s.label}</a> : s.label}</strong><p className="muted">{s.title ?? s.reason ?? `${s.minutes} min`}{s.title && s.reason && `. ${s.reason}`}</p></div>
                {s.status === 'needs_definition' || (s.status === 'empty' && s.kind !== 'reading' && s.kind !== 'topic') ? <a href="#/settings/daily">Set up</a> : <span className={`badge s-${s.status}`}>{SLOT[s.status]}</span>}</li>
            ))}</ul></section>}
          {!day.isToday && day.slots.length > 0 && <p className="muted">Daily targets: {day.slots.map((s) => `${s.target} ${SLOT[s.status]?.toLowerCase()}`).join(', ')}</p>}
          {aside(day.isToday ? 'Set aside today' : 'Set aside', [...day.deferred, ...day.blocked])}
          {aside('Missed', day.missed)}
          {aside('Canceled', day.canceled)}
          <details><summary>Filter and export</summary>
            <div className="stack">
              <select aria-label="Area" value={areaId} onChange={(e) => setArea(e.target.value)}><option value="">Any area</option>{app.catalog.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
              <CategorySelect label="Category" value={categoryId} empty="Any category" onChange={setCategory} />
              <select aria-label="Goal" value={goalId} onChange={(e) => setGoal(e.target.value)}><option value="">Any goal</option>{app.catalog.goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select>
              <label className="field"><span>Export from</span><input type="date" value={from || day.date} max={day.date} onChange={(e) => setFrom(e.target.value)} /></label>
              <div className="row"><a className="button" href={exportLink('md')}>Markdown</a><a className="button" href={exportLink('csv')}>CSV</a></div>
            </div>
          </details>
        </div>
      </div>
      {open && <TaskDialog id={open} onClose={() => { setOpen(null); void load(); }} />}
    </>
  );
}
