import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type DailyView, type Interview, type Routine, type Settings as S, type State } from './api.ts';
import { Categories } from './Categories.tsx';
import { daysText } from './Editor.tsx';
import { ZoneInput } from './Setup.tsx';
import { StepEditor } from './Steps.tsx';
import { CategorySelect, DateTime, Dialog, Empty, Field, FollowSelect, formatWhen, TagInput, useApp } from './ui.tsx';

const TABS = { categories: 'Categories', day: 'Your day', interviews: 'Interviews', general: 'General' } as const;
type Tab = keyof typeof TABS;
/** Where tabs of earlier versions went. */
const MOVED: Record<string, Tab> = { areas: 'categories', daily: 'day', claude: 'general', backups: 'general' };

/** `place` is the category and subcategory on screen, which have addresses of their own. */
export function Settings({ tab, place }: { tab: string; place: { id: number | null; sub: string | null } }) {
  const active: Tab = tab in TABS ? (tab as Tab) : MOVED[tab] ?? 'categories';
  return (
    <>
      <div className="head set-head"><h1>Settings</h1>
        <nav className="segments" aria-label="Settings">{(Object.keys(TABS) as Tab[]).map((t) => <a key={t} href={t === 'categories' ? '#/categories' : `#/settings/${t}`} aria-current={t === active ? 'page' : undefined}>{TABS[t]}</a>)}</nav></div>
      {active === 'day' ? <YourDay /> : active === 'interviews' ? <Interviews /> : active === 'general' ? <General /> : <Categories {...place} />}
    </>
  );
}

function useSettings(): [S | null, (patch: Partial<S>) => Promise<S | undefined>] {
  const app = useApp();
  const [s, setS] = useState<S | null>(null);
  useEffect(() => { void app.attempt(() => api<S>('GET', '/settings')).then((r) => r && setS(r)); /* eslint-disable-next-line */ }, []);
  const save = async (patch: Partial<S>) => {
    const r = await app.attempt(() => api<S>('PATCH', '/settings', patch));
    if (r) { setS(r); await app.refresh(); }
    return r;
  };
  return [s, save];
}

/** A titled group: what it is about on the left, its rows on the right. */
function Group({ title, hint, action, children }: { title: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section className="set-group" aria-label={title}><div className="set-about"><h2>{title}</h2>{hint && <p className="small muted">{hint}</p>}{action}</div><div className="sheet rows">{children}</div></section>;
}
function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="set-row"><span className="grow">{label}{hint && <span className="small muted">{hint}</span>}</span>{children}</label>;
}
const Switch = ({ label, hint, on, set }: { label: string; hint?: string; on: boolean; set: (on: boolean) => void }) =>
  <Row label={label} hint={hint}><input type="checkbox" role="switch" className="switch" checked={on} onChange={(e) => set(e.target.checked)} /></Row>;
/** Saves when the field is left, if the number changed and is allowed. */
const NumberBox = ({ value, min, max, save, label }: { value: number; min: number; max: number; save: (n: number) => void; label?: string }) =>
  <input key={value} aria-label={label} className="tiny" type="number" min={min} max={max} defaultValue={value} onBlur={(e) => { const n = Number(e.target.value); if (e.target.value && n !== value && Number.isInteger(n) && n >= min && n <= max) save(n); else e.target.value = String(value); }} />;

// Your day --------------------------------------------------------------------------------------

function YourDay() {
  const app = useApp();
  const [s, save] = useSettings();
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  const [targets, setTargets] = useState<S['daily'] | null>(null);
  useEffect(() => { void app.attempt(() => api('GET', '/routines')).then((r) => r && setRoutines(r.routines)); /* eslint-disable-next-line */ }, []);
  useEffect(() => { if (s) setTargets(s.daily); }, [s]);
  if (!s || !routines || !targets) return <Empty>Loading…</Empty>;
  const toggle = (r: Routine) => app.attempt(async () => { const { id, ...body } = r; setRoutines((await api('PUT', `/routines/${id}`, { ...body, active: !r.active })).routines); await app.refresh(); });
  const patch = (id: string, body: object) => app.attempt(async () => {
    await api<DailyView>('PATCH', `/daily-plan/${id}`, body);
    setTargets((await api<S>('GET', '/settings')).daily);
    await app.refresh();
    return true;
  });
  return (
    <>
      <Group title="Routines" hint="Each adds one task on the days you choose." action={<a className="text-link" href="#/edit/routine/new">New routine</a>}>
        {routines.length === 0 ? <Empty>No routines yet.</Empty> : <ul className="list">{routines.map((r) => (
          <li key={r.id} className="set-row"><span className="grow">{r.title}<span className="small muted">{[`${daysText(r.days)} at ${r.startTime}`, r.duration && `${r.duration} min`, r.steps.length > 0 && `${r.steps.length} step${r.steps.length === 1 ? '' : 's'}`].filter(Boolean).join(', ')}</span></span>
            <a className="text-link muted" aria-label={`Edit ${r.title}`} href={`#/edit/routine/${r.id}`}>Edit</a><input type="checkbox" role="switch" className="switch" aria-label={r.title} checked={r.active} onChange={() => void toggle(r)} /></li>
        ))}</ul>}
      </Group>
      <Group title="Daily targets" hint="One slot a day for each. An unfinished task moves to the next day.">
        <ul className="list">{targets.map((t) => <Target key={t.id} t={t} save={(body) => patch(t.id, body)} />)}</ul>
      </Group>
      <Group title="Between tasks">
        <ul className="list"><li><Switch label="Show the next task when I finish one" hint="Its timer never starts by itself." on={s.autoSelect} set={(autoSelect) => void save({ autoSelect })} /></li></ul>
      </Group>
    </>
  );
}

function Target({ t, save }: { t: S['daily'][number]; save: (body: object) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const missing = t.enabled && t.kind === 'custom' && !t.definition;
  const about = { custom: t.definition ?? 'Say what you do in this slot', reading: 'The next post from Engineering blogs', design: 'The next System design topic in your queue', topic: 'The next card of a topic you are learning' }[t.kind];
  return (
    <li>
      <div className="set-row"><span className="grow">{t.label}<span className={`small ${missing ? 'over' : 'muted'}`}>{t.minutes} min. {about}</span></span>
        <button className={`text-link ${missing ? '' : 'muted'}`} aria-expanded={open} aria-label={`${open ? 'Close' : missing ? 'Define' : 'Edit'} ${t.label}`} onClick={() => setOpen(!open)}>{open ? 'Close' : missing ? 'Define' : 'Edit'}</button>
        <input type="checkbox" role="switch" className="switch" aria-label={t.label} checked={t.enabled} onChange={(e) => void save({ enabled: e.target.checked })} /></div>
      {open && <div className="set-edit">
        {t.kind === 'custom' && <Define t={t} save={save} />}
        <div className="row"><label className="inline">Minutes <NumberBox value={t.minutes} min={1} max={1440} save={(minutes) => void save({ minutes })} /></label>
          {t.kind === 'custom' && <label className="inline">Category <CategorySelect value={t.categoryId} empty={t.id === 'dsa' ? 'DSA' : 'Inbox'} onChange={(categoryId) => void save({ categoryId })} /></label>}</div>
        {(t.kind === 'custom' || t.kind === 'reading') && <TargetSteps t={t} save={(steps) => save({ steps })} />}
        {t.kind === 'design' && <label className="check"><input type="checkbox" checked={!!t.catalogApproved} onChange={(e) => void save({ catalogApproved: e.target.checked })} /> When nothing is queued, add an exercise from the local catalog</label>}
        {t.kind === 'reading' && <a className="text-link" href="#/blogs">Choose what to read next</a>}
      </div>}
    </li>
  );
}

function Define({ t, save }: { t: S['daily'][number]; save: (body: object) => Promise<unknown> }) {
  const app = useApp();
  const [text, setText] = useState(t.definition ?? '');
  const submit = async () => { const definition = text.trim() || null; if (await save({ definition })) app.toast({ text: definition ? 'Saved. It appears in your queue each day.' : 'Cleared.' }); };
  return (
    <form className="define" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="field"><span>What do you do in your daily {t.label} slot?</span><input maxLength={200} value={text} placeholder={`Describe the ${t.minutes}-minute activity`} onChange={(e) => setText(e.target.value)} /></label>
      {text.trim() !== (t.definition ?? '') && <button className="soft">Save</button>}
    </form>
  );
}

function TargetSteps({ t, save }: { t: S['daily'][number]; save: (steps: string[]) => Promise<unknown> }) {
  const [steps, setSteps] = useState(t.steps ?? []);
  return <><StepEditor initial={t.steps ?? []} about={{ category: t.label, title: t.definition ?? '' }} onChange={setSteps} />
    {JSON.stringify(steps) !== JSON.stringify(t.steps ?? []) && <button className="primary" onClick={() => void save(steps)}>Save steps</button>}</>;
}

// Interviews --------------------------------------------------------------------------------------

type InterviewDraft = Omit<Interview, 'id'> & { id?: number };

function Interviews() {
  const app = useApp();
  const [s, save] = useSettings();
  const [list, setList] = useState<Interview[] | null>(null);
  const [editing, setEditing] = useState<InterviewDraft | null>(null);
  const load = useCallback(async () => { const r = await app.attempt(() => api('GET', '/interviews')); if (r) setList(r.interviews); await app.refresh(); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load]);
  if (!list || !s) return <Empty>Loading…</Empty>;
  const { now, zone } = app.state.focus;
  const blank: InterviewDraft = { company: '', role: '', round: '', startAt: null, zone, status: 'confirmed', competencies: [], exclusions: [], weakTopics: [], goalIds: [], prepMinutes: null, jobDescription: '' };
  const name = (i: Interview) => [i.round || 'Interview', i.company].filter(Boolean).join(' at ');
  return (
    <>
      <Group title="Interviews" hint="In the week before a confirmed round, matching preparation moves up your queue. It never replaces the task you are on." action={<button className="text-link" onClick={() => setEditing(blank)}>Add interview</button>}>
        {list.length === 0 ? <Empty>No interviews yet.</Empty> : <ul className="list">{list.map((i) => (
          <li key={i.id} className="set-row"><span className="grow">{name(i)}<span className="small muted">{i.startAt ? `${formatWhen(i.startAt, i.zone)}${i.zone === zone ? '' : `, ${i.zone}`}` : 'No date yet'}{i.competencies.length > 0 && `. ${i.competencies.join(', ')}`}</span></span>
            <button className="text-link muted" aria-label={`Edit ${name(i)}`} onClick={() => setEditing(i)}>Edit</button>
            {i.startAt && i.startAt > now && (i.status === 'confirmed' || i.status === 'canceled') ? <input type="checkbox" role="switch" className="switch" aria-label={`${name(i)} is going ahead`} checked={i.status === 'confirmed'} onChange={(e) => void app.attempt(async () => { await api('PATCH', `/interviews/${i.id}`, { status: e.target.checked ? 'confirmed' : 'canceled' }); await load(); })} />
              : <span className="badge">{i.status}</span>}</li>
        ))}</ul>}
      </Group>
      <Group title="Before a round"><Row label="Minutes to keep free" hint="Nothing is planned into this time."><NumberBox value={s.interviewBuffer} min={0} max={240} save={(interviewBuffer) => void save({ interviewBuffer })} /></Row></Group>
      {editing && <InterviewDialog initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </>
  );
}

function InterviewDialog({ initial, onClose, onSaved }: { initial: InterviewDraft; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const [f, setF] = useState(initial);
  const set = (p: Partial<InterviewDraft>) => setF((x) => ({ ...x, ...p }));
  const save = () => app.attempt(async () => { const { id, ...body } = f; await api(id ? 'PATCH' : 'POST', id ? `/interviews/${id}` : '/interviews', body); onSaved(); });
  return (
    <Dialog title={initial.id ? 'Edit interview' : 'New interview'} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid">
          <Field label="Company"><input required value={f.company} onChange={(e) => set({ company: e.target.value })} /></Field>
          <Field label="Role"><input value={f.role} onChange={(e) => set({ role: e.target.value })} /></Field>
          <Field label="Round"><input value={f.round} placeholder="System design" onChange={(e) => set({ round: e.target.value })} /></Field>
          <Field label="Status"><select value={f.status} onChange={(e) => set({ status: e.target.value as Interview['status'] })}><option value="tentative">Tentative</option><option value="confirmed">Confirmed</option><option value="done">Done</option><option value="canceled">Canceled</option></select></Field>
          <Field label="Starts"><DateTime zone={f.zone} value={f.startAt} onChange={(startAt) => set({ startAt })} /></Field>
          <Field label="Time zone"><ZoneInput value={f.zone} onChange={(zone) => set({ zone })} /></Field>
        </div>
        <Field label="Topics it will test" hint="Separate with commas. Tasks matching these move up."><TagInput value={f.competencies} onChange={(competencies) => set({ competencies })} placeholder="concurrency, booking" /></Field>
        <Field label="Topics it will not test"><TagInput value={f.exclusions} onChange={(exclusions) => set({ exclusions })} /></Field>
        <Field label="Topics you are weak on"><TagInput value={f.weakTopics} onChange={(weakTopics) => set({ weakTopics })} /></Field>
        {app.catalog.goals.length > 0 && <Field label="Goal"><select value={f.goalIds[0] ?? ''} onChange={(e) => set({ goalIds: e.target.value ? [Number(e.target.value)] : [] })}><option value="">None</option>{app.catalog.goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select></Field>}
        <Field label="Preparation minutes available"><input type="number" min={1} max={1440} value={f.prepMinutes ?? ''} onChange={(e) => set({ prepMinutes: Number(e.target.value) || null })} /></Field>
        <Field label="Job description" hint="Stays on this computer. Claude never receives it."><textarea rows={4} value={f.jobDescription} onChange={(e) => set({ jobDescription: e.target.value })} /></Field>
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Save</button></div>
      </form>
    </Dialog>
  );
}

// General ---------------------------------------------------------------------------------------------

function General() {
  const [s, save] = useSettings();
  const [zone, setZone] = useState('');
  useEffect(() => { if (s) setZone(s.zone); }, [s]);
  if (!s) return <Empty>Loading…</Empty>;
  const ai = (p: Partial<S['ai']>) => void save({ ai: { ...s.ai, ...p } });
  return (
    <>
      <Group title="Time and tasks"><ul className="list">
        <li className="set-row"><span className="grow">Time zone</span><form className="inline" onSubmit={(e) => { e.preventDefault(); void save({ zone }); }}>{zone !== s.zone && <button className="soft">Change</button>}<ZoneInput label="Time zone" value={zone} onChange={setZone} /></form></li>
        <li><Row label="“Tomorrow morning” means"><input type="time" defaultValue={s.morningTime} onBlur={(e) => { if (e.target.value && e.target.value !== s.morningTime) void save({ morningTime: e.target.value }); }} /></Row></li>
        <li><Row label="Most cards in one plan"><NumberBox value={s.cardCap} min={5} max={60} save={(cardCap) => void save({ cardCap })} /></Row></li>
        <li className="set-row set-stack"><span className="grow">After a task is done<span className="small muted">Unless its area or category says otherwise.</span></span><FollowSelect value={s.follow} onChange={(follow) => follow && void save({ follow })} /></li>
      </ul></Group>
      <Group title="Planning with Claude" hint="Each request is billed to your Anthropic account."><ul className="list">
        <li><Switch label="Use Claude to plan topics and goals" hint="Typing a topic then sends it straight away." on={s.ai.enabled} set={(enabled) => ai({ enabled })} /></li>
        {s.ai.enabled && <><li><Row label="Level" hint="How deep topic plans should go."><input className="set-text" defaultValue={s.level} onBlur={(e) => { const level = e.target.value.trim(); if (level && level !== s.level) void save({ level }); }} /></Row></li>
        <li><Row label="Model"><input className="set-text" defaultValue={s.ai.model} onBlur={(e) => { if (e.target.value !== s.ai.model) ai({ model: e.target.value.trim() }); }} /></Row></li>
        <li><Row label="Words to remove before sending" hint="Separate with commas. Each becomes [redacted]."><span className="set-text"><TagInput value={s.ai.redact} onChange={(redact) => ai({ redact })} /></span></Row></li>
        <li><Switch label="Keep my original request after a plan is accepted" on={s.ai.retainInput} set={(retainInput) => ai({ retainInput })} /></li></>}
        <li><details className="small"><summary>What Claude receives</summary><p>The text of the topics or request you ask it to plan, your category names, the level above, and the time budget and exclusions found in that text. It does not receive your tasks, notes, history, interviews or job descriptions. Every plan has a “See what Claude would receive” button that shows the exact data.</p><p>The server reads your sign-in or API key. The browser never sees it.</p></details></li>
      </ul></Group>
      <Backups s={s} save={save} />
    </>
  );
}

const FEW = 3;

function Backups({ s, save }: { s: S; save: (patch: Partial<S>) => Promise<unknown> }) {
  const app = useApp();
  const [list, setList] = useState<{ name: string; size: number; createdAt: number }[]>([]);
  const [all, setAll] = useState(false);
  const load = useCallback(async () => { const r = await app.attempt(() => api('GET', '/backups')); if (r) setList(r.backups); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load]);
  const restore = (name: string) => app.confirm({ title: `Replace everything with ${name}? A copy of the current data is saved first.`, options: [{ label: 'Restore', run: () => void app.attempt(async () => {
    const r = await api<State & { safety: string }>('POST', `/backups/${encodeURIComponent(name)}/restore`);
    app.setState({ focus: r.focus, today: r.today });
    await Promise.all([app.reloadCatalog(), load()]);
    app.toast({ text: `Restored. Your previous data is in ${r.safety}` });
  }) }] });
  return (
    <Group title="Backups" hint="Backups are not encrypted. Keep the folder on a disk you trust." action={<button className="text-link" onClick={() => void app.attempt(async () => { setList((await api('POST', '/backups')).backups); app.toast({ text: 'Backup saved' }); })}>Back up now</button>}>
      <ul className="list">
        <li><Switch label="Back up once a day" on={s.backup.daily} set={(daily) => void save({ backup: { ...s.backup, daily } })} /></li>
        <li><Row label="Daily copies to keep"><NumberBox value={s.backup.keep} min={1} max={90} save={(keep) => void save({ backup: { ...s.backup, keep } })} /></Row></li>
        {(all ? list : list.slice(0, FEW)).map((b) => <li key={b.name} className="set-row"><span className="grow">{formatWhen(b.createdAt, app.state.focus.zone)}<span className="small muted">{b.name}, {Math.ceil(b.size / 1024)} KB</span></span><button className="text-link muted" aria-label={`Restore ${b.name}`} onClick={() => restore(b.name)}>Restore</button></li>)}
      </ul>
      {list.length > FEW && <button className="text-link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length} backups`}</button>}
    </Group>
  );
}
