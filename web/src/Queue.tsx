import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type Priority, type QueueView } from './api.ts';
import { startSelection } from './Capture.tsx';
import { addToday, moveTopics } from './move.ts';
import { HiddenDeadlines } from './Focus.tsx';
import { CategorySelect, Dot, Empty, formatWhen, PRIORITY_LABEL, PrioritySelect, useApp } from './ui.tsx';
import { endOfDay, humanDuration, MINUTE } from '../../server/time.ts';

type Task = QueueView['eligible'][number] | QueueView['excluded'][number];
const GROUPS: Record<string, string> = {
  filtered: 'Hidden by the current filter', unestimated: 'No estimate', skipped: 'Skipped once', paused: 'Paused or archived',
};

export function Queue() {
  const app = useApp();
  const { focus } = app.state;
  const [q, setQ] = useState<QueueView | null>(null);
  const [filter, setFilter] = useState({ goalId: '', categoryId: '', tag: '', maxMinutes: '', kind: '' });
  const [picked, setPicked] = useState<number[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(async () => {
    const params = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    const r = await app.attempt(() => api<QueueView>('GET', `/queue?${params}`));
    if (r) setQ(r);
    // app changes on every render of the shell; the filter and revision decide when to reload.
    // eslint-disable-next-line
  }, [filter]);
  useEffect(() => { void load(); }, [load, focus.revision]);
  if (!q) return <Empty>Loading…</Empty>;

  const all: Task[] = [...q.eligible, ...q.excluded];
  const tags = [...new Set(all.flatMap((t) => t.tags))].sort();
  const chosen = all.filter((t) => picked?.includes(t.id));
  const start = async (id: number) => { if (await app.act('choose', {}, id)) location.hash = '#/'; };
  const reprioritize = async (t: { id: number; revision: number }, priority: Priority | null) => {
    await app.attempt(() => api('PATCH', `/tasks/${t.id}`, { revision: t.revision, priority }));
    await app.refresh();
    void load();
  };
  const cancel = async (t: { id: number; title: string }) => {
    if (await app.act('cancel', {}, t.id)) app.toast({ text: `Canceled “${t.title}”`, undo: () => void app.act('reopen', {}, t.id) });
  };
  const dayEnd = endOfDay(focus.day.date, focus.zone);
  const opens = (t: Task) => Math.max(t.availableAt ?? 0, t.snoozeUntil ?? 0);
  const parked = q.excluded.filter((t) => t.group === 'waiting' || t.group === 'blocked');
  const filtering = Object.values(filter).some(Boolean);
  const set = (k: keyof typeof filter) => (e: { target: { value: string } }) => setFilter({ ...filter, [k]: e.target.value });
  const row = (t: { id: number; title: string }) => ({
    zone: focus.zone, now: focus.now, open: open === t.id, toggle: () => setOpen(open === t.id ? null : t.id),
    picked: picked && picked.includes(t.id), pick: picked ? () => setPicked(picked.includes(t.id) ? picked.filter((x) => x !== t.id) : [...picked, t.id]) : undefined,
  });
  const edit = (t: { id: number; kind: string }) => <a className="text-link" href={`#/edit/task/${t.id}`}>{t.kind === 'task' ? 'Edit task and steps' : 'Edit'}</a>;
  const putBack = (t: { id: number; kind: string; routineId: number | null; category: string; title: string }) => t.kind === 'task' && !t.routineId
    && <button className="text-link" title={`Keep it in ${t.category} until you queue it again`} onClick={() => void moveTopics(app, [t.id], 'category', t.title)}>Put back in {t.category}</button>;
  const remove = (t: { id: number; title: string }) => <button className="text-link danger last" onClick={() => void cancel(t)}>Cancel task</button>;
  const current = !filtering && focus.current;

  return (
    <>
      <div className="head"><div><h1>Queue</h1><p className="muted">{q.eligible.length} task{q.eligible.length === 1 ? '' : 's'} ready{q.eligible.length > 0 && `, ${humanDuration(q.eligible.reduce((n, t) => n + (t.estimate ?? 0), 0) * MINUTE)}`}</p></div><FocusScope /></div>
      <HiddenDeadlines />
      {picked && (
        <div className="selection" role="status">
          <span>{chosen.length ? `${chosen.length} selected, ${chosen.reduce((n, t) => n + (t.estimate ?? 0), 0)} min` : 'Tick the tasks you want'}</span>
          {chosen.length > 0 && <><button className="primary" onClick={() => void startSelection(app, picked)}>Focus on selection</button><button onClick={() => void moveTopics(app, picked, 'category', chosen[0]!.title).then((ok) => ok && setPicked(null))}>Put back in category</button></>}
          <button className="text-link" onClick={() => setPicked(null)}>Stop selecting</button>
        </div>
      )}
      <div className="sheet rows"><ul className="list">
        {current && (
          <Row {...row(current)} t={current} number="Now" note={current.reason ?? ''} button={<a className="button start on" href="#/">Open</a>}>
            <label className="inline muted">Priority <PrioritySelect label={`Priority of ${current.title}`} value={current.priority} inherit="Same as category" onChange={(p) => void reprioritize(current, p)} /></label>{edit(current)}
          </Row>
        )}
        {q.eligible.map((t, n) => (
          <Row key={t.id} {...row(t)} t={t} number={String(n + 1)} note={`${q.pinId === t.id ? 'Pinned next' : t.reason}${t.stale ? ' Ready for over a week. Still worth doing?' : ''}`}
            button={<button className="start" aria-label={`Start ${t.title}`} onClick={() => void start(t.id)}>Start</button>}>
            <label className="inline muted">Priority <PrioritySelect label={`Priority of ${t.title}`} value={t.priority} inherit={t.priority ? 'Same as category' : `Same as category (${PRIORITY_LABEL[t.effectivePriority]})`} onChange={(p) => void reprioritize(t, p)} /></label>
            {q.pinId === t.id ? <button className="text-link" onClick={() => void app.act('unpin')}>Unpin</button> : <button className="text-link" onClick={() => void app.act('pin', {}, t.id)}>Do this next</button>}
            {edit(t)}{putBack(t)}{remove(t)}
          </Row>
        ))}
      </ul>{q.eligible.length === 0 && !current && <Empty>{filtering ? 'Nothing is ready with these filters.' : 'Nothing is ready.'}</Empty>}</div>
      {focus.counts.shelved > 0 && <p className="shelf-hint">{focus.counts.shelved} more {focus.counts.shelved === 1 ? 'topic is' : 'topics are'} waiting in your categories. <a href="#/categories">Choose what to queue</a></p>}
      {parked.length > 0 && <section className="sheet rows" aria-labelledby="parked"><h2 id="parked">Later and blocked</h2>
        <ul className="list">{parked.map((t) => (
          <Row key={t.id} {...row(t)} t={t} note={t.reason} button={t.blockReason ? <button className="text-link" onClick={() => void app.act('unblock', {}, t.id)}>Bring back</button> : null}>{edit(t)}{putBack(t)}{remove(t)}</Row>
        ))}</ul></section>}
      {Object.entries(GROUPS).map(([g, title]) => {
        const items = q.excluded.filter((t) => t.group === g);
        const day = g === 'filtered' && focus.scope.day;
        return items.length > 0 && (
          <details key={g}>
            <summary>{day ? 'Not in today’s plan' : title} ({items.length})</summary>
            <div className="sheet rows"><ul className="list">{items.map((t) => (
              <Row key={t.id} {...row(t)} t={t} note={day ? (opens(t) > dayEnd ? `Opens ${formatWhen(opens(t), focus.zone, focus.now)}` : '') : t.reason}
                button={day && opens(t) <= dayEnd ? <button className="start" onClick={() => void addToday(app, t.id, t.title)} aria-label={`Add to today: ${t.title}`}>Add to today</button> : null}>{edit(t)}{putBack(t)}{remove(t)}</Row>
            ))}</ul></div>
          </details>
        );
      })}
      <details open={filtering || undefined}><summary>More filters and plans</summary>
        <NarrowScope />
        <div className="filters">
          <span className="muted">Show in this list</span>
          <select aria-label="Goal" value={filter.goalId} onChange={set('goalId')}><option value="">Any goal</option>{q.goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select>
          <CategorySelect label="Category" value={Number(filter.categoryId) || null} empty="Any category" onChange={(v) => setFilter({ ...filter, categoryId: v ? String(v) : '' })} />
          <select aria-label="Tag" value={filter.tag} onChange={set('tag')}><option value="">Any tag</option>{tags.map((t) => <option key={t}>{t}</option>)}</select>
          <select aria-label="Duration" value={filter.maxMinutes} onChange={set('maxMinutes')}><option value="">Any length</option>{[10, 15, 30, 60].map((n) => <option key={n} value={n}>Up to {n} min</option>)}</select>
          <select aria-label="Type" value={filter.kind} onChange={set('kind')}><option value="">Tasks and reviews</option><option value="task">Tasks</option><option value="review">Reviews</option><option value="followup">Follow-ups</option></select>
        </div>
        <div className="row">{!picked && <button onClick={() => { setPicked([]); document.getElementById('main')?.scrollTo(0, 0); }}>Select several tasks</button>}<a className="button quiet" href="#/plans">Plans and goals</a></div>
      </details>
    </>
  );
}

function Row({ t, number, note, button, zone, now, open, toggle, picked, pick, children }: {
  t: Pick<Task, 'id' | 'title' | 'area' | 'category' | 'estimate' | 'dueAt' | 'checklist'>; number?: string; note: string; button: ReactNode; zone: string; now: number; open: boolean; toggle: () => void; picked: boolean | null; pick?: () => void; children: ReactNode;
}) {
  const hot = /^(overdue|due in)/i.test(note);
  const due = t.dueAt && !/due/i.test(note) && `due ${formatWhen(t.dueAt, zone, now)}`;
  return (
    <li className={number === 'Now' ? 'now' : undefined}>
      <div className="q-row">
        {pick && number !== 'Now' && <input type="checkbox" checked={!!picked} onChange={pick} aria-label={`Select ${t.title}`} />}
        <button className="q-main" aria-expanded={open} onClick={toggle}>
          {number && <span className="num-col wide-only">{number}</span>}
          <span className="q-text">
            <span className="q-title"><span>{t.title}</span><span className="meta small"><Dot area={t.area} />{[t.category, t.estimate && `${t.estimate} min`, t.checklist.length > 0 && `${t.checklist.length} step${t.checklist.length === 1 ? '' : 's'}`, due].filter(Boolean).join(', ')}</span></span>
            {note && <span className={`why small ${hot ? 'over' : 'muted'}`}>{note}</span>}
          </span>
        </button>
        {button}
      </div>
      {open && <div className="drawer">{children}</div>}
    </li>
  );
}

/** Limits what the focus card may offer. The filters further down only change this list. */
function FocusScope() {
  const { state: { focus: f }, catalog, act } = useApp();
  const narrow = f.scope.goalId ? `g${f.scope.goalId}` : f.scope.categoryId ? `c${f.scope.categoryId}` : '';
  const all = !f.selection && !narrow && !f.scope.areaId && !f.scope.day;
  return (
    <div className="scopes">
      <div className="segments" role="group" aria-label="Focus only on">
        {f.day.planned && <button aria-pressed={!f.selection && !!f.scope.day} onClick={() => void act('scope', { scope: { day: true } })}>Today’s plan</button>}
        <button aria-pressed={all} onClick={() => void act('scope', { scope: {} })}>Everything</button>
        {f.selection && <button aria-pressed="true" onClick={() => void act('clear_selection')}>Your selection</button>}
        {catalog.areas.filter((a) => !a.archived && a.name !== 'Inbox').map((a) => <button key={a.id} aria-pressed={!f.selection && f.scope.areaId === a.id} onClick={() => void act('scope', { scope: { areaId: a.id } })}>{a.name.replace(/^Interview preparation$/, 'Interview prep')}</button>)}
        {narrow && <button aria-pressed="true" onClick={() => void act('scope', { scope: {} })}>{f.scope.name?.split('/').at(-1)}</button>}
      </div>
      <label className="inline muted">Fits in <select className="bare" value={f.scope.maxMinutes ?? ''} onChange={(e) => void act('scope', { scope: scopeIds(f.scope), maxMinutes: Number(e.target.value) || null })}>
        <option value="">any time</option>{[10, 15, 20, 30, 45, 60].map((n) => <option key={n} value={n}>{n} min</option>)}</select></label>
      {f.scope.maxMinutes && <label className="check"><input type="checkbox" checked={f.scope.showUnestimated} onChange={(e) => void act('scope', { scope: scopeIds(f.scope), showUnestimated: e.target.checked })} /> Show unestimated</label>}
    </div>
  );
}

/** Keeps the focus card to a single category or goal. */
function NarrowScope() {
  const { state: { focus: f }, catalog, act } = useApp();
  const narrow = f.scope.goalId ? `g${f.scope.goalId}` : f.scope.categoryId ? `c${f.scope.categoryId}` : '';
  return (
    <label className="filters"><span className="muted">Focus only on</span>
      <select aria-label="Focus on one category or goal" value={narrow} onChange={(e) => {
        const id = Number(e.target.value.slice(1));
        void act('scope', { scope: e.target.value[0] === 'g' ? { goalId: id } : e.target.value[0] === 'c' ? { categoryId: id } : {} });
      }}>
        <option value="">One category or goal</option>
        <optgroup label="Categories">{catalog.categories.filter((c) => !c.archived).map((c) => <option key={c.id} value={`c${c.id}`}>{c.name}</option>)}</optgroup>
        {catalog.goals.length > 0 && <optgroup label="Goals">{catalog.goals.map((g) => <option key={g.id} value={`g${g.id}`}>{g.title}</option>)}</optgroup>}
      </select>
    </label>
  );
}
const scopeIds = ({ areaId, categoryId, goalId, day }: { areaId?: number; categoryId?: number; goalId?: number; day?: boolean }) => ({ areaId, categoryId, goalId, day });
