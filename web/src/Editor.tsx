import { useEffect, useState, type ReactNode } from 'react';
import { api, type DailyView, type Priority, type QueueView, type Routine } from './api.ts';
import { goBack } from './move.ts';
import { StepEditor } from './Steps.tsx';
import { CategorySelect, DateTime, Dialog, Empty, Field, FollowSelect, formatWhen, PrioritySelect, shortDate, useApp } from './ui.tsx';

/** One page for tasks and routines. It works on a copy until Save. */
export function Editor({ kind, id }: { kind: string; id: string }) {
  if (kind === 'routine') return <RoutinePage id={id === 'new' ? null : Number(id)} />;
  return <TaskPage id={Number(id)} />;
}

function Layout({ kind, title, setTitle, steps, children, onSave, onCancel, ready = true }: { kind: string; title: string; setTitle: (t: string) => void; steps: ReactNode; children: ReactNode; onSave: () => Promise<unknown>; onCancel: () => void; ready?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); if (busy) return; setBusy(true); void onSave().finally(() => setBusy(false)); }}>
      <label className="edit-title"><span>{kind}</span><input required maxLength={300} placeholder="Name it" value={title} autoFocus={!title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></label>
      <div className="edit-cols">{steps && <div className="edit-steps">{steps}</div>}<div className="edit-side">{children}</div></div>
      <div className="edit-go"><button className="big go" disabled={busy || !ready}>Save</button><button type="button" className="quiet muted" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

function Minutes({ value, onChange }: { value: number | null; onChange: (n: number | null) => void }) {
  const by = (n: number) => onChange(Math.min(1440, Math.max(5, (value ?? 0) + n)));
  return (
    <div className="side-row" role="group" aria-label="Time"><span>Time</span><span className="minutes">
      <button type="button" aria-label="Five minutes less" onClick={() => by(-5)}>−</button>
      <input type="number" aria-label="Minutes" min={1} max={1440} placeholder="–" value={value ?? ''} onChange={(e) => onChange(Number(e.target.value) || null)} /><span>min</span>
      <button type="button" aria-label="Five minutes more" onClick={() => by(5)}>+</button></span></div>
  );
}

const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

/** Whether new tasks in the category begin with these steps. */
function useStarter(categoryId: number | null, steps: string[]) {
  const app = useApp();
  const category = app.catalog.categories.find((c) => c.id === categoryId);
  const current = !!category?.starterSteps.length && same(category.starterSteps, steps);
  const [choice, setChoice] = useState<boolean | null>(null);
  const on = choice ?? current;
  return {
    box: category && category.name !== 'Inbox' && <label className="check top-aligned"><input type="checkbox" checked={on} onChange={(e) => setChoice(e.target.checked)} /><span>Start every new {category.name} task with these steps</span></label>,
    save: async () => {
      if (!category || choice === null || (choice ? current : !category.starterSteps.length)) return;
      await api('PATCH', `/categories/${category.id}`, { starterSteps: choice ? steps : [] });
      await app.reloadCatalog();
    },
  };
}

function TaskPage({ id }: { id: number }) {
  const app = useApp();
  const zone = app.state.focus.zone;
  const [d, setD] = useState<any>(null);
  const [form, setForm] = useState<any>(null);
  const [others, setOthers] = useState<{ id: number; title: string }[]>([]);
  const [target, setTarget] = useState<{ id: string; label: string } | null>(null);
  const [daily, setDaily] = useState(true);
  useEffect(() => {
    void app.attempt(() => api('GET', `/tasks/${id}`)).then((r) => {
      if (!r) return goBack();
      setD(r);
      setForm({ ...r.task, prerequisites: r.prerequisites.map((p: { id: number }) => p.id) });
    });
    api<QueueView>('GET', '/queue').then((q) => setOthers([...q.eligible, ...q.excluded])).catch(() => {});
    api<DailyView>('GET', '/daily-plan').then((v) => setTarget(v.slots.find((s) => s.taskId === id && (s.kind === 'custom' || s.kind === 'reading')) ?? null)).catch(() => {});
    // eslint-disable-next-line
  }, [id]);
  const starter = useStarter(form?.categoryId ?? null, form?.checklist ?? []);
  if (!d || !form) return <Empty>Loading…</Empty>;
  const t = d.task;
  if (t.status !== 'open') return <Empty>“{t.title}” is finished, so it cannot be edited. <a href="#/today">Open Today</a></Empty>;
  const set = (patch: object) => setForm({ ...form, ...patch });
  const save = () => app.attempt(async () => {
    await api('PATCH', `/tasks/${id}`, {
      revision: t.revision, title: form.title, doneWhen: form.doneWhen, categoryId: form.categoryId, priority: form.priority as Priority | null,
      estimate: form.estimate, notes: form.notes, artifact: form.artifact, prerequisites: form.prerequisites,
      ...(same(form.checklist, t.checklist) ? {} : { checklist: form.checklist }),
      ...(form.availableAt !== t.availableAt ? { availableAt: form.availableAt } : {}), ...(form.dueAt !== t.dueAt ? { dueAt: form.dueAt } : {}),
    });
    if (form.followChange) await api('PATCH', `/tasks/${id}/follow-up`, { follow: form.followChange });
    if (target && daily && !t.routineId && !same(form.checklist, t.checklist)) await api('PATCH', `/daily-plan/${target.id}`, { steps: form.checklist });
    await starter.save();
    await app.refresh();
    app.toast({ text: `Saved “${form.title.trim()}”.` });
    goBack();
  });
  const category = app.catalog.categories.find((c) => c.id === form.categoryId)?.name ?? t.category;
  const cancel = async () => {
    if (await app.act('cancel', {}, id)) { app.toast({ text: `Canceled “${t.title}”`, undo: () => void app.act('reopen', {}, id) }); goBack(); }
  };
  return (
    <Layout kind={t.kind === 'review' ? 'Review' : t.kind === 'followup' ? 'Follow-up' : 'Task'} title={form.title} setTitle={(title) => set({ title })} onSave={save} onCancel={goBack}
      steps={t.kind === 'task' && <StepEditor offer initial={t.checklist} about={{ category, title: form.title }} onChange={(checklist) => setForm((f: any) => ({ ...f, checklist }))} />}>
      <Field label="Category"><CategorySelect value={form.categoryId} onChange={(categoryId) => set({ categoryId })} /></Field>
      <Minutes value={form.estimate} onChange={(estimate) => set({ estimate })} />
      <Field label="Done when"><textarea rows={3} maxLength={500} value={form.doneWhen} onChange={(e) => set({ doneWhen: e.target.value })} /></Field>
      {t.kind === 'task' && (t.routineId ? <p className="muted">This routine uses these steps every time.</p>
        : target ? <label className="check top-aligned"><input type="checkbox" checked={daily} onChange={(e) => setDaily(e.target.checked)} /><span>Use these steps for {target.label} every day</span></label> : starter.box)}
      <details><summary>Dates, priority and notes</summary><div className="stack">
        <Field label="Priority"><PrioritySelect value={form.priority} onChange={(priority) => set({ priority })} /></Field>
        <Field label="Available from"><DateTime zone={zone} value={form.availableAt} onChange={(availableAt) => set({ availableAt })} /></Field>
        <Field label="Deadline"><DateTime zone={zone} value={form.dueAt} onChange={(dueAt) => set({ dueAt })} /></Field>
        <Field label="Needs first" hint={d.prerequisites.map((p: any) => `${p.title} (${p.status})`).join(', ')}>
          <select value={form.prerequisites[0] ?? ''} onChange={(e) => set({ prerequisites: e.target.value ? [Number(e.target.value), ...form.prerequisites.slice(1)] : [] })}>
            <option value="">Nothing</option>
            {[...d.prerequisites, ...others.filter((x) => x.id !== id && !d.prerequisites.some((p: any) => p.id === x.id))].map((x: any) => <option key={x.id} value={x.id}>{x.title}</option>)}
          </select>
        </Field>
        {t.kind === 'task' && <div className="field"><span>After completion</span><FollowSelect value={form.followChange ?? null} inherit="Use category default" onChange={(followChange) => set({ followChange })} /></div>}
        <Field label="Notes"><textarea rows={3} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        <Field label="Link to a diagram or file"><input value={form.artifact} onChange={(e) => set({ artifact: e.target.value })} /></Field>
      </div></details>
      <Past d={d} zone={zone} />
      <button type="button" className="text-link danger" onClick={() => void cancel()}>Cancel this task</button>
    </Layout>
  );
}

function Past({ d, zone }: { d: any; zone: string }) {
  return (
    <details><summary>History</summary>
      {d.reviews.map((r: any) => (
        <div key={r.id} className="small"><strong>{r.mode === 'series' ? `Revision ${r.passed}/${r.rounds}` : 'Follow-up'}</strong> {r.status}{r.nextDue && `, next ${r.nextDue}`}
          <ul>{r.history.map((h: any) => <li key={h.id}>{h.date}: round {h.round}, {h.outcome}</li>)}</ul></div>
      ))}
      <ul className="small">{d.events.map((e: any, i: number) => <li key={i}>{formatWhen(e.at, zone)}: {e.action.replace('_', ' ')}{e.reversed && ' (undone)'}</li>)}</ul></details>
  );
}

/** A finished task: its notes can still be read and changed. An open one goes to its editor. */
export function TaskDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const app = useApp();
  const [d, setD] = useState<any>(null);
  const [notes, setNotes] = useState('');
  useEffect(() => {
    void app.attempt(() => api('GET', `/tasks/${id}`)).then((r) => {
      if (!r) return onClose();
      if (r.task.status === 'open') { location.hash = `#/edit/task/${id}`; return; }
      setD(r);
      setNotes(r.task.notes);
    });
    // eslint-disable-next-line
  }, [id]);
  if (!d) return null;
  const save = () => app.attempt(async () => { await api('PATCH', `/tasks/${id}`, { revision: d.task.revision, notes }); await app.refresh(); onClose(); });
  return (
    <Dialog title={d.task.title} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Notes"><textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Past d={d} zone={app.state.focus.zone} />
        <div className="row end"><button type="button" onClick={() => { onClose(); void app.act('reopen', {}, id); }}>Reopen</button><button className="primary">Save</button></div>
      </form>
    </Dialog>
  );
}

// Routines ---------------------------------------------------------------------------------------

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
export function daysText(days: number[]): string {
  const key = [...days].sort().join('');
  return key === '0123456' ? 'Every day' : key === '12345' ? 'Weekdays' : key === '06' ? 'Weekends' : WEEK.filter((d) => days.includes(d)).map((d) => DAYS[d]!.slice(0, 3)).join(', ');
}

interface RoutineDraft { title: string; categoryId: number | null; days: number[]; startTime: string; duration?: number | null; deadlineTime?: string | null; startDate?: string; endDate?: string | null; missedPolicy?: 'expire' | 'carry'; active?: boolean; steps?: string[] }

function RoutinePage({ id }: { id: number | null }) {
  const app = useApp();
  const [initial, setInitial] = useState<RoutineDraft | null>(id === null ? { title: '', categoryId: null, days: [1, 2, 3, 4, 5], startTime: '07:00', duration: 30 } : null);
  useEffect(() => {
    if (id === null) return;
    void app.attempt(() => api<{ routines: Routine[] }>('GET', '/routines')).then((r) => { const found = r?.routines.find((x) => x.id === id); if (found) setInitial(found); else goBack(); });
    // eslint-disable-next-line
  }, [id]);
  return initial ? <RoutineForm {...(id === null ? {} : { id })} initial={initial} onDone={goBack} /> : <Empty>Loading…</Empty>;
}

export function RoutineForm({ id, initial, onDone }: { id?: number; initial: RoutineDraft; onDone: () => void }) {
  const app = useApp();
  const [f, setF] = useState<RoutineDraft>(initial);
  const [dates, setDates] = useState<string[]>([]);
  const set = (p: Partial<RoutineDraft>) => setF((x) => ({ ...x, ...p }));
  const body = JSON.stringify({ title: f.title, categoryId: f.categoryId, days: f.days, startTime: f.startTime, duration: f.duration ?? null, deadlineTime: f.deadlineTime || null, startDate: f.startDate || undefined, endDate: f.endDate || null, missedPolicy: f.missedPolicy, active: f.active, steps: f.steps });
  const category = app.catalog.categories.find((c) => c.id === f.categoryId)?.name ?? '';
  const ready = !!(f.title.trim() && f.categoryId && f.days.length && f.startTime);
  const starter = useStarter(f.categoryId, f.steps ?? []);
  useEffect(() => {
    if (!ready) return setDates([]);
    const t = setTimeout(() => { api('POST', '/routines/preview', JSON.parse(body)).then((r) => setDates(r.dates)).catch(() => setDates([])); }, 250);
    return () => clearTimeout(t);
  }, [body, ready]);
  const save = () => app.attempt(async () => {
    await api(id ? 'PUT' : 'POST', id ? `/routines/${id}` : '/routines', JSON.parse(body));
    await starter.save();
    await app.refresh();
    app.toast({ text: `Saved “${f.title.trim()}”.` });
    onDone();
  });
  return (
    <Layout kind={id ? 'Routine' : 'New routine'} title={f.title} setTitle={(title) => set({ title })} onSave={save} onCancel={onDone} ready={ready}
      steps={<StepEditor initial={initial.steps ?? []} about={{ category, title: f.title }} onChange={(steps) => set({ steps })} />}>
      <Field label="Category"><CategorySelect value={f.categoryId} empty="Choose…" onChange={(categoryId) => set({ categoryId })} /></Field>
      <Minutes value={f.duration ?? null} onChange={(duration) => set({ duration })} />
      <div role="group" aria-label="Days"><div className="side-row"><span>Days</span><span>{f.days.length ? daysText(f.days) : 'Pick at least one'}</span></div>
        <div className="day-picks">{WEEK.map((d) => <button key={d} type="button" aria-label={DAYS[d]} aria-pressed={f.days.includes(d)} onClick={() => set({ days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d] })}>{DAYS[d]![0]}</button>)}</div></div>
      <label className="side-row"><span>Starts at</span><input type="time" required value={f.startTime} onChange={(e) => set({ startTime: e.target.value })} /></label>
      {dates.length > 0 && <p className="muted">Next: {dates.map(shortDate).join(', ')}</p>}
      <details><summary>Deadline, dates, missed days</summary><div className="stack">
        <label className="side-row"><span>Finish by</span><input type="time" value={f.deadlineTime ?? ''} onChange={(e) => set({ deadlineTime: e.target.value || null })} /></label>
        <label className="side-row"><span>First day</span><input type="date" value={f.startDate ?? ''} onChange={(e) => set({ startDate: e.target.value || undefined })} /></label>
        <label className="side-row"><span>Ends on</span><input type="date" value={f.endDate ?? ''} onChange={(e) => set({ endDate: e.target.value || null })} /></label>
        <Field label="If you miss a day"><select value={f.missedPolicy ?? 'expire'} onChange={(e) => set({ missedPolicy: e.target.value as 'expire' | 'carry' })}><option value="expire">Record it as missed</option><option value="carry">Carry it to the next day</option></select></Field>
      </div></details>
      {starter.box}
      {id && <p className="small muted">New steps and minutes also reach today’s open task. Other changes start with the next one.</p>}
    </Layout>
  );
}
