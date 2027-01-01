import { useCallback, useEffect, useState } from 'react';
import { api, type Priority, type QueueView } from './api.ts';
import { startSelection } from './Capture.tsx';
import { addToday, moveTopics } from './move.ts';
import { HiddenDeadlines } from './Focus.tsx';
import { CategorySelect, DateTime, Dialog, Dot, Empty, Field, FollowSelect, formatWhen, PRIORITY_LABEL, PrioritySelect, StepFields, useApp } from './ui.tsx';
import { endOfDay } from '../../server/time.ts';

type Task = QueueView['eligible'][number] | QueueView['excluded'][number];
const GROUPS: Record<string, string> = {
  filtered: 'Hidden by the current filter', unestimated: 'No estimate', skipped: 'Skipped once', paused: 'Paused or archived',
};

export function Queue() {
  const app = useApp();
  const { focus } = app.state;
  const [q, setQ] = useState<QueueView | null>(null);
  const [filter, setFilter] = useState({ goalId: '', categoryId: '', tag: '', maxMinutes: '', kind: '' });
  const [picked, setPicked] = useState<number[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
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
  const chosen = all.filter((t) => picked.includes(t.id));
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const start = async (id: number) => { if (await app.act('choose', {}, id)) location.hash = '#/'; };
  const reprioritize = async (t: { id: number; revision: number }, priority: Priority | null) => {
    await app.attempt(() => api('PATCH', `/tasks/${t.id}`, { revision: t.revision, priority }));
    await app.refresh();
    void load();
  };
  const dayEnd = endOfDay(focus.day.date, focus.zone);
  const opens = (t: Task) => Math.max(t.availableAt ?? 0, t.snoozeUntil ?? 0);
  const parked = q.excluded.filter((t) => t.group === 'waiting' || t.group === 'blocked');
  const filtering = Object.values(filter).some(Boolean);
  const set = (k: keyof typeof filter) => (e: { target: { value: string } }) => setFilter({ ...filter, [k]: e.target.value });

  return (
    <>
      <div className="head"><h1>Queue</h1><FocusScope /></div>
      <HiddenDeadlines />
      <details open={filtering || undefined}><summary>More filters and plans</summary>
        <NarrowScope />
        <div className="filters">
          <span className="muted">Show in this list</span>
          <select aria-label="Goal" value={filter.goalId} onChange={set('goalId')}><option value="">Any goal</option>{q.goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select>
          <CategorySelect value={Number(filter.categoryId) || null} empty="Any category" onChange={(v) => setFilter({ ...filter, categoryId: v ? String(v) : '' })} />
          <select aria-label="Tag" value={filter.tag} onChange={set('tag')}><option value="">Any tag</option>{tags.map((t) => <option key={t}>{t}</option>)}</select>
          <select aria-label="Duration" value={filter.maxMinutes} onChange={set('maxMinutes')}><option value="">Any length</option>{[10, 15, 30, 60].map((n) => <option key={n} value={n}>Up to {n} min</option>)}</select>
          <select aria-label="Type" value={filter.kind} onChange={set('kind')}><option value="">Tasks and reviews</option><option value="task">Tasks</option><option value="review">Reviews</option><option value="followup">Follow-ups</option></select>
          <a className="button quiet" href="#/plans">Plans and goals</a>
        </div>
      </details>
      {chosen.length > 0 && (
        <div className="selection" role="status">
          <span>{chosen.length} selected, {chosen.reduce((n, t) => n + (t.estimate ?? 0), 0)} min</span>
          <button className="primary" onClick={() => void startSelection(app, picked)}>Focus on selection</button><button onClick={() => void moveTopics(app, picked, 'category', chosen[0]!.title).then((ok) => ok && setPicked([]))}>Put back in category</button><button className="link" onClick={() => setPicked([])}>Clear</button>
        </div>
      )}
      <div className="sheet"><ol className="list">
        {focus.current && !filtering && (
          <Row t={{ ...focus.current, scenario: focus.current.scenario?.title ?? null }} number="Now" note={focus.current.reason ?? ""} edit={setEditing} zone={focus.zone}
            priority={<PrioritySelect label={`Priority of ${focus.current.title}`} value={focus.current.priority} onChange={(p) => void reprioritize(focus.current!, p)} />}>
            <a className="button wash" href="#/">Back to this card</a>
          </Row>
        )}
        {q.eligible.map((t, n) => (
          <Row key={t.id} t={t} number={String(n + 1)} picked={picked.includes(t.id)} toggle={toggle} edit={setEditing} zone={focus.zone}
            note={`${t.reason}${t.stale ? ' Ready for over a week. Still worth doing?' : ''}`}
            priority={<PrioritySelect label={`Priority of ${t.title}`} value={t.priority} inherit={t.priority ? 'Inherit' : `${PRIORITY_LABEL[t.effectivePriority]} (inherited)`} onChange={(p) => void reprioritize(t, p)} />}>
            {q.pinId === t.id ? <button className="pinned" onClick={() => void app.act('unpin')}>Pinned</button> : <button onClick={() => void app.act('pin', {}, t.id)}>Pin next</button>}
            {t.kind === 'task' && !t.routineId && <button aria-label={`Put back in ${t.category}: ${t.title}`} title={`Keep it in ${t.category} until you pull it again`} onClick={() => void moveTopics(app, [t.id], 'category', t.title)}>Put back</button>}
            <button className="soft" onClick={() => void start(t.id)}>Start now</button>
          </Row>
        ))}
      </ol>{q.eligible.length === 0 && <Empty>{filtering ? 'Nothing is ready with these filters.' : 'Nothing else is ready.'}</Empty>}</div>
      {focus.counts.shelved > 0 && <p className="shelf-hint">{focus.counts.shelved} more {focus.counts.shelved === 1 ? 'topic is' : 'topics are'} waiting in your categories. <a href="#/categories">Choose what to pull in</a></p>}
      {parked.length > 0 && <section><h2>Not ready yet</h2>
        <ul className="list">{parked.map((t) => (
          <li key={t.id} className="item q"><div className="grow"><button className="title" onClick={() => setEditing(t.id)}>{t.title}</button></div><span className="grow muted">{t.reason}</span>
            {t.blockReason && <button onClick={() => void app.act('unblock', {}, t.id)}>Make it ready</button>}</li>
        ))}</ul></section>}
      {Object.entries(GROUPS).map(([g, title]) => {
        const items = q.excluded.filter((t) => t.group === g);
        return items.length > 0 && (
          <details key={g}>
            <summary>{g === 'filtered' && focus.scope.day ? 'Not in today’s plan' : title} ({items.length})</summary>
            <ul className="list">{items.map((t) => <Row key={t.id} t={t} picked={picked.includes(t.id)} toggle={toggle} edit={setEditing} note={g === 'filtered' && focus.scope.day ? (opens(t) > dayEnd ? `Opens ${formatWhen(opens(t), focus.zone, focus.now)}` : '') : t.reason} zone={focus.zone}>
              {g === 'filtered' && focus.scope.day && opens(t) <= dayEnd && <button onClick={() => void addToday(app, t.id, t.title)} aria-label={`Add to today: ${t.title}`}>Add to today</button>}</Row>)}</ul>
          </details>
        );
      })}
      {editing && <TaskDialog id={editing} tasks={all} onClose={() => { setEditing(null); void load(); }} />}
    </>
  );
}

function Row({ t, number, picked, toggle, edit, note, priority, children, zone }: {
  t: Pick<Task, 'id' | 'title' | 'area' | 'category' | 'scenario' | 'estimate' | 'dueAt'>; number?: string; picked?: boolean; toggle?: (id: number) => void; edit: (id: number) => void; note: string; priority?: React.ReactNode; children?: React.ReactNode; zone: string;
}) {
  return (
    <li className={`item q ${number === 'Now' ? 'now' : ''}`}>
      {toggle ? <input type="checkbox" checked={!!picked} onChange={() => toggle(t.id)} aria-label={`Select ${t.title}`} /> : <span className="spacer" />}
      {number && <span className="num-col">{number}</span>}
      <div className="grow">
        <button className="title" onClick={() => edit(t.id)}>{t.title}</button>
        <p className="meta"><Dot area={t.area} />{[t.category, t.scenario !== t.title && t.scenario, t.estimate && `${t.estimate} min`, t.dueAt && `due ${formatWhen(t.dueAt, zone)}`].filter(Boolean).join(', ')}</p>
      </div>
      <span className="why">{note}</span>
      {priority}
      {children && <div className="row">{children}</div>}
    </li>
  );
}

/** Limits what the focus card may offer. The filters below it only change this list. */
function FocusScope() {
  const { state: { focus: f }, catalog, act } = useApp();
  const narrow = f.scope.goalId ? `g${f.scope.goalId}` : f.scope.categoryId ? `c${f.scope.categoryId}` : '';
  const all = !f.selection && !narrow && !f.scope.areaId && !f.scope.day;
  return (
    <div className="inline" role="group" aria-label="Focus only on">
      {f.day.planned && <button className="chip" aria-pressed={!f.selection && !!f.scope.day} onClick={() => void act('scope', { scope: { day: true } })}>Today’s plan</button>}
      <button className="chip" aria-pressed={all} onClick={() => void act('scope', { scope: {} })}>Everything</button>
      {f.selection && <button className="chip" aria-pressed="true" onClick={() => void act('clear_selection')}>Your selection</button>}
      {catalog.areas.filter((a) => !a.archived && a.name !== 'Inbox').map((a) => <button key={a.id} className="chip" aria-pressed={!f.selection && f.scope.areaId === a.id} onClick={() => void act('scope', { scope: { areaId: a.id } })}>{a.name}</button>)}
      {narrow && <button className="chip" aria-pressed="true" onClick={() => void act('scope', { scope: {} })}>{f.scope.name?.split('/').at(-1)}</button>}
      <label className="inline">Fits in <select value={f.scope.maxMinutes ?? ''} onChange={(e) => void act('scope', { scope: scopeIds(f.scope), maxMinutes: Number(e.target.value) || null })}>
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

export function TaskDialog({ id, tasks = [], onClose }: { id: number; tasks?: { id: number; title: string }[]; onClose: () => void }) {
  const app = useApp();
  const zone = app.state.focus.zone;
  const [d, setD] = useState<any>(null);
  const [form, setForm] = useState<any>(null);
  useEffect(() => {
    void app.attempt(() => api('GET', `/tasks/${id}`)).then((r) => {
      if (!r) return onClose();
      setD(r);
      setForm({ ...r.task, prerequisites: r.prerequisites.map((p: { id: number }) => p.id) });
    });
    // eslint-disable-next-line
  }, [id]);
  if (!d || !form) return null;
  const t = d.task;
  const set = (patch: object) => setForm({ ...form, ...patch });
  const save = () => app.attempt(async () => {
    await api('PATCH', `/tasks/${id}`, {
      revision: t.revision, title: form.title, description: form.description, doneWhen: form.doneWhen, categoryId: form.categoryId, priority: form.priority as Priority | null,
      estimate: form.estimate, notes: form.notes, artifact: form.artifact, prerequisites: form.prerequisites,
      checklist: form.checklist,
      ...(form.availableAt !== t.availableAt ? { availableAt: form.availableAt } : {}), ...(form.dueAt !== t.dueAt ? { dueAt: form.dueAt } : {}),
    });
    if (form.followChange) await api('PATCH', `/tasks/${id}/follow-up`, { follow: form.followChange });
    await app.refresh();
    onClose();
  });
  return (
    <Dialog title={t.status === 'open' ? 'Edit task' : t.title} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {t.status === 'open' && <>
          <Field label="Task"><input required value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          <StepFields about={t} value={t.checklist} onChange={(checklist) => set({ checklist })} />
          <Field label="Done when"><input value={form.doneWhen} onChange={(e) => set({ doneWhen: e.target.value })} /></Field>
          <div className="grid">
            <Field label="Category"><CategorySelect value={form.categoryId} onChange={(categoryId) => set({ categoryId })} /></Field>
            <Field label="Priority"><PrioritySelect value={form.priority} onChange={(priority) => set({ priority })} /></Field>
            <Field label="Available from"><DateTime zone={zone} value={form.availableAt} onChange={(availableAt) => set({ availableAt })} /></Field>
            <Field label="Deadline"><DateTime zone={zone} value={form.dueAt} onChange={(dueAt) => set({ dueAt })} /></Field>
            <Field label="Minutes"><input type="number" min={1} max={1440} value={form.estimate ?? ''} onChange={(e) => set({ estimate: Number(e.target.value) || null })} /></Field>
            <Field label="Needs first" hint={d.prerequisites.map((p: any) => `${p.title} (${p.status})`).join(', ')}>
              <select value={form.prerequisites[0] ?? ''} onChange={(e) => set({ prerequisites: e.target.value ? [Number(e.target.value), ...form.prerequisites.slice(1)] : [] })}>
                <option value="">Nothing</option>
                {[...d.prerequisites, ...tasks.filter((x) => x.id !== id && !d.prerequisites.some((p: any) => p.id === x.id))].map((x: any) => <option key={x.id} value={x.id}>{x.title}</option>)}
              </select>
            </Field>
          </div>
          {t.kind === 'task' && <div className="field"><span>After completion</span><FollowSelect value={form.followChange ?? null} inherit="Use category default" onChange={(followChange) => set({ followChange })} /></div>}
        </>}
        <Field label="Notes"><textarea rows={3} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {d.reviews.map((r: any) => (
          <div key={r.id} className="small"><strong>{r.mode === 'series' ? `Revision ${r.passed}/${r.rounds}` : 'Follow-up'}</strong> {r.status}{r.nextDue && ` · next ${r.nextDue}`}
            <ul>{r.history.map((h: any) => <li key={h.id}>{h.date}: round {h.round}, {h.outcome}</li>)}</ul></div>
        ))}
        <details><summary>History</summary><ul className="small">{d.events.map((e: any, i: number) => <li key={i}>{formatWhen(e.at, zone)} · {e.action.replace('_', ' ')}{e.reversed && ' (undone)'}</li>)}</ul></details>
        <div className="row end">
          {t.status === 'open' ? <button type="button" className="danger" onClick={() => { onClose(); void app.act('cancel', {}, id).then((r) => r && app.toast({ text: `Canceled “${t.title}”`, undo: () => void app.act('reopen', {}, id) })); }}>Cancel task</button>
            : <button type="button" onClick={() => { onClose(); void app.act('reopen', {}, id); }}>Reopen</button>}
          <button className="primary">Save</button>
        </div>
      </form>
    </Dialog>
  );
}
