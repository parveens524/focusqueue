import { useCallback, useEffect, useState } from 'react';
import { api, type DailyView, type DayView, type HistoryItem } from './api.ts';
import { TaskDialog } from './Queue.tsx';
import { CategorySelect, Empty, formatDate, formatWhen, useApp } from './ui.tsx';
import { addDays, humanDuration, MINUTE } from '../../server/time.ts';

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

  const go = (n: number) => setDate(addDays(day.date, n));
  const r = day.reviewSummary;
  const t = day.totals;
  const undo = async (i: HistoryItem) => { if (i.taskId && await app.act('reopen', {}, i.taskId)) void load(); };
  const table = (title: string, items: HistoryItem[], credit: boolean) => items.length > 0 && (
    <section>
      <h2>{title}</h2>
      <div className="scroll"><table>
        <thead><tr><th>Time</th><th>Task</th><th>Category</th>{credit ? <th className="num">Tracked</th> : <th>Reason</th>}<th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{items.map((i, n) => (
          <tr key={n}>
            <td>{i.time}</td>
            <td>{i.taskId ? <button className="title" onClick={() => setOpen(i.taskId)}>{i.title}</button> : i.title}{i.outcome && <span className="muted"> · {OUTCOME[i.outcome]}</span>}{credit && i.notes && <p className="muted small pre">{i.notes}</p>}</td>
            <td>{i.category.replace('/', ' / ')}</td>
            {credit ? <td className="num">{i.minutes === null ? <span className="muted">Untracked</span> : `${i.minutes} min`}</td> : <td>{i.reason ?? ''}</td>}
            <td>{credit && i.taskId && i.status === 'done' && <button className="link" aria-label={`Undo ${i.title}`} onClick={() => void undo(i)}>Undo</button>}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  );
  const nothing = ![day.completed, day.followups, day.reviews, day.deferred, day.missed, day.canceled, day.blocked].some((x) => x.length);
  const exportLink = (format: string) => `/api/history/export?from=${from || day.date}&to=${day.date}&format=${format}${query ? `&${query}` : ''}`;

  return (
    <>
      <div className="head">
        <h1>{day.isToday ? 'Today' : formatDate(day.date)}</h1>
        <div className="inline"><button aria-label="Previous day" onClick={() => go(-1)}>←</button><input type="date" aria-label="Date" value={day.date} onChange={(e) => e.target.value && setDate(e.target.value)} /><button aria-label="Next day" onClick={() => go(1)}>→</button>{!day.isToday && <button onClick={() => setDate('')}>Today</button>}</div>
      </div>
      <p className="lead"><strong>{t.completed} completed</strong> · {t.trackedMinutes} minutes tracked · {day.deferred.length} deferred</p>
      {(r.due > 0 || r.overdue > 0) && <p>{r.due} review{r.due === 1 ? '' : 's'} due, {r.attempted} attempted, {r.recalled} recalled independently, {r.untouched} untouched{r.overdue > 0 && `. ${r.overdue} carried over from earlier`}. <a href="#/reviews">Open reviews</a></p>}
      <div className="filters">
        <select aria-label="Area" value={areaId} onChange={(e) => setArea(e.target.value)}><option value="">Any area</option>{app.catalog.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <CategorySelect value={categoryId} empty="Any category" onChange={setCategory} />
        <select aria-label="Goal" value={goalId} onChange={(e) => setGoal(e.target.value)}><option value="">Any goal</option>{app.catalog.goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select>
      </div>

      {day.isToday && daily && daily.crunch && (
        <section className="panel">
          <h2>{daily.crunch.label}: {humanDuration(daily.crunch.minutes * MINUTE)} left to prepare</h2>
          {daily.crunch.fits.length > 0 && <p>Fits: {daily.crunch.fits.map((x) => x.title).join(', ')}</p>}
          {daily.crunch.deferred.length > 0 && <ul className="small">{daily.crunch.deferred.map((x) => <li key={x.id}>{x.title}: {x.reason}</li>)}</ul>}
          {daily.crunch.atRisk.length > 0 && <p className="warn-text">Deadlines at risk: {daily.crunch.atRisk.map((x) => `${x.title} (${formatWhen(x.dueAt, day.zone)})`).join(', ')}</p>}
        </section>
      )}
      {day.isToday && daily && daily.slots.length > 0 && (
        <section><h2>Daily targets</h2>
          <ul className="list">{daily.slots.map((s) => (
            <li key={s.id} className="item"><div className="grow"><strong>{s.label}</strong> <span className="muted">{s.minutes} min</span><p className="small">{s.title ?? s.reason}{s.title && s.reason && ` · ${s.reason}`}</p></div>
              <span className={`badge s-${s.status}`}>{SLOT[s.status]}</span>{(s.status === 'needs_definition' || (s.status === 'empty' && s.kind !== 'reading' && s.kind !== 'topic')) && <a href="#/settings/daily">Set up</a>}</li>
          ))}</ul>
        </section>
      )}
      {!day.isToday && day.slots.length > 0 && <p className="small muted">Daily targets: {day.slots.map((s) => `${s.target} ${SLOT[s.status]?.toLowerCase()}`).join(', ')}</p>}
      {nothing && <Empty>Nothing recorded {day.isToday ? 'yet today' : 'on this day'}.</Empty>}
      {table('Finished', day.completed, true)}
      {table('Follow-ups', day.followups, true)}
      {table('Reviews', day.reviews, true)}
      {table('Deferred', day.deferred, false)}
      {table('Missed', day.missed, false)}
      {table('Blocked', day.blocked, false)}
      {table('Canceled', day.canceled, false)}
      <details><summary>Export</summary>
        <div className="row"><label className="field"><span>From</span><input type="date" value={from || day.date} max={day.date} onChange={(e) => setFrom(e.target.value)} /></label><a className="button" href={exportLink('md')}>Markdown</a><a className="button" href={exportLink('csv')}>CSV</a></div>
      </details>
      {open && <TaskDialog id={open} onClose={() => { setOpen(null); void load(); }} />}
    </>
  );
}
