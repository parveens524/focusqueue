import { useCallback, useEffect, useState } from 'react';
import { api, type AreaRow, type Article, type Category, type DailyView, type Interview, type Routine, type Settings as S, type State } from './api.ts';
import { ZoneInput } from './Setup.tsx';
import { CategorySelect, DateTime, Dialog, Dot, Empty, Field, FollowSelect, formatDate, formatWhen, PRIORITY_LABEL, PrioritySelect, safeLink, TagInput, StepFields, useApp } from './ui.tsx';

const TABS = { areas: 'Areas', routines: 'Routines', interviews: 'Interviews', daily: 'Daily targets', reading: 'Reading', claude: 'Claude', general: 'General', backups: 'Backups' } as const;
type Tab = keyof typeof TABS;

export function Settings({ tab }: { tab: string }) {
  const active: Tab = tab in TABS ? (tab as Tab) : 'areas';
  const View = { areas: Areas, routines: Routines, interviews: Interviews, daily: Daily, reading: Reading, claude: Claude, general: General, backups: Backups }[active];
  return (
    <>
      <div className="head"><h1>Settings</h1></div>
      <nav className="tabs" aria-label="Settings">{(Object.keys(TABS) as Tab[]).map((t) => <a key={t} className="button chip" href={`#/settings/${t}`} aria-current={t === active ? 'page' : undefined}>{TABS[t]}</a>)}</nav>
      <View />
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

// Areas ---------------------------------------------------------------------------------------

function Areas() {
  const app = useApp();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<Category | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const patch = (path: string, body: object, title?: string): Promise<unknown> => app.attempt(async () => {
    try { await api('PATCH', path, body); } catch (e) {
      const err = e as { code?: string; message: string };
      if (err.code !== 'open_tasks') throw e;
      app.confirm({ title: `${err.message}`, options: [{ label: `Pause the open tasks with ${title ?? 'it'}`, run: () => void patch(path, { ...body, openTasks: 'pause' }) }] });
      return;
    }
    await Promise.all([app.reloadCatalog(), app.refresh()]);
  });
  const add = (body: object) => app.attempt(async () => { await api('POST', '/categories', body); await app.reloadCatalog(); });
  return (
    <>
      {app.catalog.areas.filter((a) => showArchived || !a.archived).map((a) => (
        <section key={a.id} className="panel">
          <AreaHead a={a} patch={(b) => void patch(`/areas/${a.id}`, b, a.name)} />
          <ul className="list">
            {app.catalog.categories.filter((c) => c.areaId === a.id && (showArchived || !c.ownArchived)).map((c) => (
              <li key={c.id} className="item"><Dot area={a.name} /><button className="title" onClick={() => setCategory(c)}>{c.name}</button><span className="grow" />
                <span className="small muted">{[c.ownArchived && 'Archived', c.ownPaused && 'Paused', c.override && c.overrideExpiresAt ? `${PRIORITY_LABEL[c.override]} until ${formatWhen(c.overrideExpiresAt, app.state.focus.zone)}` : null].filter(Boolean).join(', ')}</span>
                <PrioritySelect label={`Priority of ${c.name}`} value={c.priority} onChange={(priority) => void patch(`/categories/${c.id}`, { priority })} /></li>
            ))}
          </ul>
          <AddName label={`New category in ${a.name}`} onAdd={(n) => void add({ name: n, areaId: a.id })} />
        </section>
      ))}
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { void add({ name: 'General', area: name.trim() }); setName(''); } }}>
        <input aria-label="New area" placeholder="New area" value={name} onChange={(e) => setName(e.target.value)} /><button>Add area</button>
      </form>
      <label className="check"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label>
      {category && <CategoryDialog c={category} onClose={() => setCategory(null)} patch={(b) => patch(`/categories/${category.id}`, b, category.name)} />}
    </>
  );
}

function AreaHead({ a, patch }: { a: AreaRow; patch: (b: object) => void }) {
  const [name, setName] = useState(a.name);
  return (
    <div className="row between">
      <input className="plain" aria-label="Area name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => { if (name.trim() && name !== a.name) patch({ name }); else setName(a.name); }} />
      <span className="inline"><label className="inline small">Priority <PrioritySelect value={a.priority} onChange={(priority) => patch({ priority })} /></label>
        <button className="quiet" onClick={() => patch({ paused: !a.paused })}>{a.paused ? 'Resume' : 'Pause'}</button><button className="quiet" onClick={() => patch({ archived: !a.archived })}>{a.archived ? 'Restore' : 'Archive'}</button></span>
    </div>
  );
}

function AddName({ label, onAdd }: { label: string; onAdd: (n: string) => void }) {
  const [v, setV] = useState('');
  return <form className="row" onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV(''); } }}><input aria-label={label} placeholder="New category" value={v} onChange={(e) => setV(e.target.value)} /><button className="quiet">Add</button></form>;
}

function CategoryDialog({ c, onClose, patch }: { c: Category; onClose: () => void; patch: (b: object) => Promise<unknown> }) {
  const app = useApp();
  const zone = app.state.focus.zone;
  const [f, setF] = useState({ name: c.name, areaId: c.areaId, priority: c.priority, follow: c.follow });
  const [boost, setBoost] = useState<{ priority: 'urgent' | 'high' | 'normal' | 'low'; expiresAt: number | null }>({ priority: c.override ?? 'high', expiresAt: c.overrideExpiresAt });
  const [moveTo, setMoveTo] = useState<number | null>(null);
  const go = (b: object) => { onClose(); void patch(b); };
  return (
    <Dialog title={c.name} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); go(f); }}>
        <div className="grid">
          <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Area"><select value={f.areaId} onChange={(e) => setF({ ...f, areaId: Number(e.target.value) })}>{app.catalog.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
          <Field label="Priority"><PrioritySelect value={f.priority} onChange={(priority) => setF({ ...f, priority })} /></Field>
        </div>
        <div className="field"><span>After a task is done</span><FollowSelect value={f.follow} inherit="Inherit" onChange={(follow) => setF({ ...f, follow })} /></div>
        <div className="row end"><button className="primary">Save</button></div>
      </form>
      <h3>Temporary priority</h3>
      <div className="row">
        <PrioritySelect value={boost.priority} onChange={(p) => setBoost({ ...boost, priority: p ?? 'normal' })} /><label className="inline">until <DateTime zone={zone} value={boost.expiresAt} onChange={(expiresAt) => setBoost({ ...boost, expiresAt })} /></label>
        <button disabled={!boost.expiresAt} onClick={() => go({ override: boost })}>Set</button>{c.override && <button className="quiet" onClick={() => go({ override: null })}>Clear</button>}
      </div>
      <h3>Pause or archive</h3>
      <div className="row">
        <button onClick={() => go({ paused: !c.ownPaused })}>{c.ownPaused ? 'Resume' : 'Pause'}</button>
        {c.ownArchived ? <button onClick={() => go({ archived: false })}>Restore</button> : <>
          <button onClick={() => go({ archived: true, ...(moveTo ? { openTasks: moveTo } : {}) })}>Archive</button>
          <label className="inline small">moving open tasks to <CategorySelect value={moveTo} empty="Ask me" onChange={setMoveTo} /></label></>}
      </div>
    </Dialog>
  );
}

// Routines --------------------------------------------------------------------------------------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
interface RoutineDraft { title: string; categoryId: number | null; days: number[]; startTime: string; duration?: number | null; deadlineTime?: string | null; startDate?: string; endDate?: string | null; missedPolicy?: 'expire' | 'carry'; active?: boolean; steps?: string[] }

export function RoutineForm({ id, initial, onDone }: { id?: number; initial: RoutineDraft; onDone: () => void }) {
  const app = useApp();
  const [f, setF] = useState<RoutineDraft>(initial);
  const [dates, setDates] = useState<string[]>([]);
  const set = (p: Partial<RoutineDraft>) => setF((x) => ({ ...x, ...p }));
  const body = JSON.stringify({ title: f.title, categoryId: f.categoryId, days: f.days, startTime: f.startTime, duration: f.duration ?? null, deadlineTime: f.deadlineTime || null, startDate: f.startDate || undefined, endDate: f.endDate || null, missedPolicy: f.missedPolicy, active: f.active, steps: f.steps });
  const category = app.catalog.categories.find((c) => c.id === f.categoryId)?.name ?? '';
  const ready = !!(f.title.trim() && f.categoryId && f.days.length && f.startTime);
  useEffect(() => {
    if (!ready) return setDates([]);
    const t = setTimeout(() => { api('POST', '/routines/preview', JSON.parse(body)).then((r) => setDates(r.dates)).catch(() => setDates([])); }, 250);
    return () => clearTimeout(t);
  }, [body, ready]);
  const save = () => app.attempt(async () => {
    await api(id ? 'PUT' : 'POST', id ? `/routines/${id}` : '/routines', JSON.parse(body));
    await app.refresh();
    app.toast({ text: 'Routine saved' });
    onDone();
  });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field label="Routine"><input required value={f.title} onChange={(e) => set({ title: e.target.value })} /></Field>
      <fieldset className="days"><legend>Days</legend>{[1, 2, 3, 4, 5, 6, 0].map((d) => <label key={d} className="check"><input type="checkbox" checked={f.days.includes(d)} onChange={() => set({ days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d] })} />{DAYS[d]}</label>)}</fieldset>
      <div className="grid">
        <Field label="Category"><CategorySelect value={f.categoryId} empty="Choose…" onChange={(categoryId) => set({ categoryId })} /></Field>
        <Field label="Start time"><input type="time" required value={f.startTime} onChange={(e) => set({ startTime: e.target.value })} /></Field>
        <Field label="Minutes"><input type="number" min={1} max={1440} value={f.duration ?? ''} onChange={(e) => set({ duration: Number(e.target.value) || null })} /></Field>
        <Field label="Deadline (optional)"><input type="time" value={f.deadlineTime ?? ''} onChange={(e) => set({ deadlineTime: e.target.value || null })} /></Field>
        <Field label="From"><input type="date" value={f.startDate ?? ''} onChange={(e) => set({ startDate: e.target.value || undefined })} /></Field>
        <Field label="Until (optional)"><input type="date" value={f.endDate ?? ''} onChange={(e) => set({ endDate: e.target.value || null })} /></Field>
        <Field label="If a day is missed"><select value={f.missedPolicy ?? 'expire'} onChange={(e) => set({ missedPolicy: e.target.value as 'expire' | 'carry' })}><option value="expire">Record it as missed</option><option value="carry">Keep it in the queue</option></select></Field>
      </div>
      <StepFields about={{ category, title: f.title }} value={initial.steps ?? []} onChange={(steps) => set({ steps })} />
      {dates.length > 0 && <p className="note">Next: {dates.map(formatDate).join(', ')}</p>}
      <div className="row end"><button type="button" onClick={onDone}>Cancel</button><button className="primary" disabled={!ready}>Save routine</button></div>
    </form>
  );
}

function Routines() {
  const app = useApp();
  const [list, setList] = useState<Routine[] | null>(null);
  const [editing, setEditing] = useState<Routine | 'new' | null>(null);
  const load = useCallback(async () => { const r = await app.attempt(() => api('GET', '/routines')); if (r) setList(r.routines); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load]);
  if (!list) return <Empty>Loading…</Empty>;
  const toggle = (r: Routine) => app.attempt(async () => { const { id, ...body } = r; setList((await api('PUT', `/routines/${id}`, { ...body, active: !r.active })).routines); await app.refresh(); });
  return (
    <>
      <p className="muted">A routine creates one task on each chosen day. Changes to its steps and minutes also reach today’s open task. Everything else starts with the next one.</p>
      {list.length === 0 ? <Empty>No routines yet.</Empty> : <ul className="list">{list.map((r) => (
        <li key={r.id} className="item"><div className="grow"><button className="title" onClick={() => setEditing(r)}>{r.title}</button><p className="small muted">{r.days.length === 7 ? 'Every day' : r.days.map((d) => DAYS[d]).join(', ')} at {r.startTime}{r.duration && ` · ${r.duration} min`}{r.steps.length > 0 && ` · ${r.steps.length} step${r.steps.length === 1 ? '' : 's'}`}{!r.active && ' · Paused'}</p></div><button className="quiet" onClick={() => void toggle(r)}>{r.active ? 'Pause' : 'Resume'}</button></li>
      ))}</ul>}
      <button className="primary" onClick={() => setEditing('new')}>Add routine</button>
      {editing && <Dialog title={editing === 'new' ? 'New routine' : 'Edit routine'} onClose={() => setEditing(null)}>
        <RoutineForm {...(editing === 'new' ? {} : { id: editing.id })} initial={editing === 'new' ? { title: '', categoryId: null, days: [1, 2, 3, 4, 5], startTime: '07:00' } : editing} onDone={() => { setEditing(null); void load(); }} />
      </Dialog>}
    </>
  );
}

// Interviews --------------------------------------------------------------------------------------

type InterviewDraft = Omit<Interview, 'id'> & { id?: number };

function Interviews() {
  const app = useApp();
  const [list, setList] = useState<Interview[] | null>(null);
  const [editing, setEditing] = useState<InterviewDraft | null>(null);
  const load = useCallback(async () => { const r = await app.attempt(() => api('GET', '/interviews')); if (r) setList(r.interviews); await app.refresh(); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load]);
  if (!list) return <Empty>Loading…</Empty>;
  const blank: InterviewDraft = { company: '', role: '', round: '', startAt: null, zone: app.state.focus.zone, status: 'confirmed', competencies: [], exclusions: [], weakTopics: [], goalIds: [], prepMinutes: null, jobDescription: '' };
  return (
    <>
      <p className="muted">In the week before a confirmed round, matching preparation moves up the queue. It never replaces the task you are on, and it stops when the interview starts.</p>
      {list.length === 0 ? <Empty>No interviews yet.</Empty> : <ul className="list">{list.map((i) => (
        <li key={i.id} className="item"><div className="grow"><button className="title" onClick={() => setEditing(i)}>{[i.round || 'Interview', i.company].join(' at ')}</button><p className="small muted">{i.startAt ? `${formatWhen(i.startAt, i.zone)}, ${i.zone}` : 'No date yet'}{i.competencies.length > 0 && ` · ${i.competencies.join(', ')}`}</p></div><span className="badge">{i.status}</span></li>
      ))}</ul>}
      <button className="primary" onClick={() => setEditing(blank)}>Add interview</button>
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

// Daily targets ---------------------------------------------------------------------------------------

function Daily() {
  const app = useApp();
  const [s] = useSettings();
  const [targets, setTargets] = useState<S['daily'] | null>(null);
  useEffect(() => { if (s) setTargets(s.daily); }, [s]);
  if (!targets) return <Empty>Loading…</Empty>;
  const save = (id: string, patch: object) => app.attempt(async () => { await api<DailyView>('PATCH', `/daily-plan/${id}`, patch); setTargets((await api<S>('GET', '/settings')).daily); await app.refresh(); });
  return (
    <>
      <p className="muted">Each target is one slot a day. An unfinished task rolls into the next day instead of being copied.</p>
      {targets.map((t) => (
        <section key={t.id} className="panel stack">
          <div className="row between"><label className="check"><input type="checkbox" checked={t.enabled} onChange={(e) => void save(t.id, { enabled: e.target.checked })} /><strong>{t.label}</strong></label>
            <label className="inline">Minutes <input className="tiny" type="number" min={1} max={1440} defaultValue={t.minutes} onBlur={(e) => { const n = Number(e.target.value); if (n > 0 && n !== t.minutes) void save(t.id, { minutes: n }); }} /></label></div>
          {t.kind === 'custom' && <>
            <Field label={`What does ${t.label} mean?`} hint="No task is created until you say."><input defaultValue={t.definition ?? ''} placeholder="For example: review one database topic" onBlur={(e) => { if (e.target.value !== (t.definition ?? '')) void save(t.id, { definition: e.target.value.trim() || null }); }} /></Field>
            <Field label="Category"><CategorySelect value={t.categoryId} empty={t.id === 'dsa' ? 'DSA' : 'Inbox'} onChange={(categoryId) => void save(t.id, { categoryId })} /></Field>
          </>}
          {(t.kind === 'custom' || t.kind === 'reading') && <StepFields about={{ category: t.label, title: t.definition ?? '' }} value={t.steps ?? []} onLeave={(steps) => { if (JSON.stringify(steps) !== JSON.stringify(t.steps ?? [])) void save(t.id, { steps }); }} />}
          {t.kind === 'design' && <label className="check"><input type="checkbox" checked={!!t.catalogApproved} onChange={(e) => void save(t.id, { catalogApproved: e.target.checked })} /> When nothing is queued, add an exercise from the local catalog</label>}
          {t.kind === 'topic' && <p className="small muted">Takes the next ready card from the topics you added.</p>}
          {t.kind === 'reading' && <p className="small"><a href="#/settings/reading">Choose sources and topics</a></p>}
        </section>
      ))}
    </>
  );
}

// Reading -----------------------------------------------------------------------------------------------

function Reading() {
  const app = useApp();
  const [r, setR] = useState<(S['reading'] & { articles: Article[] }) | null>(null);
  const [checking, setChecking] = useState('');
  const load = useCallback(async () => { const x = await app.attempt(() => api('GET', '/reading')); if (x) setR(x); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load]);
  if (!r) return <Empty>Loading…</Empty>;
  const save = (patch: Partial<S['reading']>) => app.attempt(async () => { await api('PATCH', '/settings', { reading: { topics: r.topics, sources: r.sources, ...patch } }); await load(); });
  const refresh = (body: object, name: string) => {
    setChecking(name);
    void app.attempt(async () => {
      const x = await api('POST', '/reading/refresh', body);
      setR(x);
      app.toast({ text: x.results.map((y: any) => `${y.source ?? y.name ?? name}: ${y.ok ? `${y.added} new` : y.error}`).join(' · ') || 'No sources are on' });
    }).finally(() => setChecking(''));
  };
  const change = (n: number, patch: object) => void save({ sources: r.sources.map((s, i) => (i === n ? { ...s, ...patch } : s)) });
  return (
    <>
      <p className="muted">Titles and links come from each site’s own feed, once a day. A source turns on after its feed passes a check.</p>
      <Field label="Topics" hint="An article is suggested only if it matches one of these."><TagInput value={r.topics} onChange={(topics) => void save({ topics })} /></Field>
      <ul className="list">{r.sources.map((s, n) => (
        <li key={s.name} className="item block">
          <div className="row between"><label className="check"><input type="checkbox" checked={s.enabled} disabled={!s.verifiedAt} onChange={(e) => change(n, { enabled: e.target.checked })} /><strong>{s.name}</strong></label>
            <span className="inline"><a href={s.url} target="_blank" rel="noreferrer noopener">Open site</a><button disabled={!s.feedUrl || !!checking} onClick={() => refresh({ verify: s.name }, s.name)}>{checking === s.name ? 'Checking…' : 'Check feed'}</button></span></div>
          <Field label="Feed URL"><input defaultValue={s.feedUrl ?? ''} onBlur={(e) => { const v = e.target.value.trim() || null; if (v !== s.feedUrl) change(n, { feedUrl: v, verifiedAt: null, enabled: false }); }} /></Field>
          <p className="small muted">{s.verifiedAt ? `Checked ${formatWhen(s.verifiedAt, app.state.focus.zone)}` : 'Not checked yet'}{s.note && ` · ${s.note}`}</p>
        </li>
      ))}</ul>
      <button onClick={() => refresh({ force: true }, 'all')} disabled={!!checking}>Refresh now</button>
      <h2>Articles</h2>
      {r.articles.length === 0 ? <Empty>No articles yet. Check a feed above.</Empty> : <ul className="list">{r.articles.map((a) => (
        <li key={a.id} className="item"><div className="grow">{safeLink(a.url) ? <a href={a.url} target="_blank" rel="noreferrer noopener">{a.title}</a> : a.title}<p className="small muted">{a.publisher} · {a.state}</p></div>
          {a.state === 'unread' && <button className="quiet" onClick={() => void app.attempt(async () => { await api('PATCH', `/articles/${a.id}`, { state: 'dismissed' }); await load(); })}>Dismiss</button>}</li>
      ))}</ul>}
    </>
  );
}

// Claude -----------------------------------------------------------------------------------------------------

function Claude() {
  const [s, save] = useSettings();
  if (!s) return <Empty>Loading…</Empty>;
  const set = (p: Partial<S['ai']>) => void save({ ai: { ...s.ai, ...p } });
  return (
    <div className="stack">
      <label className="check"><input type="checkbox" checked={s.ai.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Use Claude to plan topics and goals</label>
      <p>Claude receives the text of the topics or request you ask it to plan, your category names, the level below, and the time budget and exclusions found in that text. It does not receive your tasks, notes, history, interviews or job descriptions. Typing a topic sends it straight away. Every plan has a “See what Claude would receive” button that shows the exact data.</p>
      <p className="muted">Each request is billed to your Anthropic account. The server reads your sign-in or API key; the browser never sees it.</p>
      <Field label="Level" hint="How deep topic plans should go."><input defaultValue={s.level} onBlur={(e) => { const level = e.target.value.trim(); if (level && level !== s.level) void save({ level }); }} /></Field>
      <Field label="Model"><input defaultValue={s.ai.model} onBlur={(e) => { if (e.target.value !== s.ai.model) set({ model: e.target.value.trim() }); }} /></Field>
      <Field label="Words to remove before sending" hint="Separate with commas. Each becomes [redacted]."><TagInput value={s.ai.redact} onChange={(redact) => set({ redact })} /></Field>
      <label className="check"><input type="checkbox" checked={s.ai.retainInput} onChange={(e) => set({ retainInput: e.target.checked })} /> Keep my original request after a plan is accepted</label>
    </div>
  );
}

// General and backups ---------------------------------------------------------------------------------------------

function General() {
  const [s, save] = useSettings();
  const [zone, setZone] = useState('');
  useEffect(() => { if (s) setZone(s.zone); }, [s]);
  if (!s) return <Empty>Loading…</Empty>;
  return (
    <div className="stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void save({ zone }); }}><Field label="Time zone"><ZoneInput value={zone} onChange={setZone} /></Field>{zone !== s.zone && <button className="primary">Change</button>}</form>
      <label className="check"><input type="checkbox" checked={s.autoSelect} onChange={(e) => void save({ autoSelect: e.target.checked })} /> Show the next task as soon as one is done</label>
      <Field label="“Tomorrow morning” means"><input type="time" defaultValue={s.morningTime} onBlur={(e) => { if (e.target.value && e.target.value !== s.morningTime) void save({ morningTime: e.target.value }); }} /></Field>
      <Field label="Minutes to keep free before an interview"><input type="number" min={0} max={240} defaultValue={s.interviewBuffer} onBlur={(e) => { const n = Number(e.target.value); if (n !== s.interviewBuffer) void save({ interviewBuffer: n }); }} /></Field>
      <Field label="Most cards in one plan"><input type="number" min={5} max={60} defaultValue={s.cardCap} onBlur={(e) => { const n = Number(e.target.value); if (n !== s.cardCap) void save({ cardCap: n }); }} /></Field>
      <div className="field"><span>After a task is done, unless its area or category says otherwise</span><FollowSelect value={s.follow} onChange={(follow) => follow && void save({ follow })} /></div>
    </div>
  );
}

function Backups() {
  const app = useApp();
  const [s, save] = useSettings();
  const [list, setList] = useState<{ name: string; size: number; createdAt: number }[] | null>(null);
  const load = useCallback(async () => { const r = await app.attempt(() => api('GET', '/backups')); if (r) setList(r.backups); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load]);
  if (!s || !list) return <Empty>Loading…</Empty>;
  const restore = (name: string) => app.confirm({ title: `Replace everything with ${name}? A copy of the current data is saved first.`, options: [{ label: 'Restore', run: () => void app.attempt(async () => {
    const r = await api<State & { safety: string }>('POST', `/backups/${encodeURIComponent(name)}/restore`);
    app.setState({ focus: r.focus, today: r.today });
    await Promise.all([app.reloadCatalog(), load()]);
    app.toast({ text: `Restored. Your previous data is in ${r.safety}` });
  }) }] });
  return (
    <div className="stack">
      <label className="check"><input type="checkbox" checked={s.backup.daily} onChange={(e) => void save({ backup: { ...s.backup, daily: e.target.checked } })} /> Back up once a day</label>
      <Field label="Daily copies to keep"><input type="number" min={1} max={90} defaultValue={s.backup.keep} onBlur={(e) => { const n = Number(e.target.value); if (n > 0 && n !== s.backup.keep) void save({ backup: { ...s.backup, keep: n } }); }} /></Field>
      <div className="row"><button className="primary" onClick={() => void app.attempt(async () => { setList((await api('POST', '/backups')).backups); app.toast({ text: 'Backup saved' }); })}>Back up now</button></div>
      <p className="small muted">Backups are not encrypted. Keep the folder on a disk you trust.</p>
      {list.length === 0 ? <Empty>No backups yet.</Empty> : <ul className="list">{list.map((b) => <li key={b.name} className="item"><div className="grow">{b.name}<p className="small muted">{formatWhen(b.createdAt, app.state.focus.zone)} · {Math.ceil(b.size / 1024)} KB</p></div><button onClick={() => restore(b.name)}>Restore</button></li>)}</ul>}
    </div>
  );
}
