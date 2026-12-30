import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, newId, type DayPlanView, type State } from './api.ts';
import { ASSUMED_MINUTES, size, suggest, toggle } from '../../server/fit.ts';
import { Empty, formatWhen, hue, useApp } from './ui.tsx';

const HOURS = [60, 120, 180, 240];
const FIRST = 12;

const duration = (m: number) => [m >= 60 && `${Math.floor(m / 60)} h`, (m % 60 > 0 || !m) && `${m % 60} min`].filter(Boolean).join(' ');

/** Pick what fits into the time there is today. Nothing outside the plan is offered until it is done. */
export function DayPlan() {
  const app = useApp();
  const { focus: f } = app.state;
  const [data, setData] = useState<DayPlanView | null>(null);
  const [minutes, setMinutes] = useState(120);
  // Null means the suggestion for the chosen time.
  const [picks, setPicks] = useState<number[] | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (first = false) => {
    const r = await app.attempt(() => api<DayPlanView>('GET', '/day-plan'));
    if (!r) return;
    setData(r);
    if (first && r.minutes) setMinutes(r.minutes);
    if (first && r.picked.length) setPicks(r.picked);
    // eslint-disable-next-line
  }, []);
  useEffect(() => { void load(true); }, [load]);
  useEffect(() => { void load(); }, [load, f.revision]);
  if (!data) return <Empty>Loading…</Empty>;

  const { candidates, next } = data;
  const on = new Set(picks ?? suggest(candidates, minutes));
  const used = candidates.filter((c) => on.has(c.id));
  const sum = used.reduce((n, c) => n + size(c), 0);
  const free = minutes - sum;
  const shown = all ? candidates : candidates.filter((c, n) => n < FIRST || on.has(c.id));

  const send = async (path: string, body: object): Promise<void> => {
    setBusy(true);
    try {
      const r = await api<State>('POST', path, { ...body, commandId: newId() });
      app.setState({ focus: r.focus, today: r.today });
      location.hash = '#/';
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirm_scope') {
        app.confirm({ title: e.message, options: [{ label: 'Finish it first', run: () => void send(path, { ...body, current: 'keep' }) }, { label: 'Switch now', run: () => void send(path, { ...body, current: 'switch' }) }] });
      } else {
        await app.attempt(() => Promise.reject(e));
        void load();
      }
    } finally { setBusy(false); }
  };

  return (
    <div className="plan-day">
      <div className="plan-head">
        <h1>What fits today?</h1>
        <div role="group" aria-label="Time you have today" className="segments">
          {HOURS.map((m) => <button key={m} aria-pressed={minutes === m} onClick={() => { setMinutes(m); setPicks(null); }}>{m / 60} h</button>)}
        </div>
      </div>
      {candidates.length === 0 ? (
        <div className="sheet"><Empty>Nothing in your queue is ready. {f.counts.shelved > 0 ? <a href="#/categories">Pull some topics in from your categories</a> : 'Add a task, a topic or a goal below.'}</Empty></div>
      ) : <>
        <div>
          <p className="plan-sum" role="status"><span>{used.length} task{used.length === 1 ? '' : 's'}, {duration(sum)}</span><span className={free < 0 ? 'over' : 'muted'}>{free > 0 ? `${duration(free)} left for surprises` : free < 0 ? `${duration(-free)} more than you have` : 'Exactly full'}</span></p>
          <div className="capacity" aria-hidden="true">{used.map((c) => <span key={c.id} className={`a-${hue(c.area)}`} style={{ width: `calc(${size(c) / Math.max(minutes, sum) * 100}% - 3px)` }} />)}</div>
        </div>
        <div className="sheet plan-rows">
          {shown.map((c) => (
            <label key={c.id} className={`plan-row a-${hue(c.area)}`}>
              <input type="checkbox" checked={on.has(c.id)} onChange={() => setPicks(toggle(candidates, used.map((u) => u.id), c.id))} />
              <span className="plan-text"><span className={on.has(c.id) ? undefined : 'muted'}>{c.title}</span><span className="why">{c.why}</span></span>
              <span className="mins">{c.estimate === null && <span aria-hidden="true">~</span>}{size(c)} min{c.estimate === null && <span className="sr-only">, no estimate</span>}</span>
            </label>
          ))}
          {shown.length < candidates.length && <button className="link" onClick={() => setAll(true)}>Show {candidates.length - shown.length} more</button>}
        </div>
        {shown.some((c) => c.estimate === null) && <p className="small muted">~ means there is no estimate yet, so the task counts as {ASSUMED_MINUTES} minutes.</p>}
      </>}
      <div className="plan-go">
        <div className="actions">
          {candidates.length > 0 && <button className="big go" disabled={busy || !used.length} onClick={() => void send('/day-plan', { taskIds: used.map((c) => c.id), minutes })}>{f.scope.day ? 'Update my day' : 'Start my day'}</button>}
          {f.scope.day ? <a className="button quiet muted" href="#/">Keep my plan</a> : <button className="quiet muted" disabled={busy} onClick={() => void send('/day-plan/skip', {})}>Skip planning</button>}
        </div>
        {next && <span className="muted wide-only">Plus “{next.title}” at {formatWhen(next.at, f.zone, f.now)}</span>}
      </div>
    </div>
  );
}
