import { useState } from 'react';
import { api, type AreaRow, type Category } from './api.ts';
import { CategorySelect, DateTime, Dialog, Field, FollowSelect, formatWhen, PRIORITY_LABEL, PrioritySelect, useApp } from './ui.tsx';

/** Saves a change to an area or category. Closing one with open tasks asks what happens to them. */
function usePatch() {
  const app = useApp();
  const patch = (path: string, body: object, title: string): Promise<unknown> => app.attempt(async () => {
    try { await api('PATCH', path, body); } catch (e) {
      const err = e as { code?: string; message: string };
      if (err.code !== 'open_tasks') throw e;
      app.confirm({ title: err.message, options: [{ label: `Pause the open tasks with ${title}`, run: () => void patch(path, { ...body, openTasks: 'pause' }, title) }] });
      return;
    }
    await Promise.all([app.reloadCatalog(), app.refresh()]);
  });
  return patch;
}

/** Priority and settings of the category on screen. */
export function CategoryTools({ id }: { id: number }) {
  const { catalog, state: { focus } } = useApp();
  const patch = usePatch();
  const [open, setOpen] = useState(false);
  const c = catalog.categories.find((x) => x.id === id);
  if (!c || c.name === 'Inbox') return null;
  return (
    <>
      <label className="inline muted">Priority <PrioritySelect label={`Priority of ${c.name}`} value={c.priority} inherit={`Same as ${c.area}`} onChange={(priority) => void patch(`/categories/${id}`, { priority }, c.name)} /></label>
      {c.override && c.overrideExpiresAt && <span className="small muted">{PRIORITY_LABEL[c.override]} until {formatWhen(c.overrideExpiresAt, focus.zone)}</span>}
      <button className="text-link" onClick={() => setOpen(true)}>Edit category</button>
      {open && <CategoryDialog c={c} onClose={() => setOpen(false)} patch={(b) => patch(`/categories/${id}`, b, c.name)} />}
    </>
  );
}

/** The area above a category's name. It opens the area's own settings. */
export function AreaLink({ id }: { id: number }) {
  const { catalog } = useApp();
  const patch = usePatch();
  const [open, setOpen] = useState(false);
  const c = catalog.categories.find((x) => x.id === id);
  const a = catalog.areas.find((x) => x.id === c?.areaId);
  if (!a || a.name === 'Inbox') return null;
  return <><button className="crumb" title={`Edit the area ${a.name}`} onClick={() => setOpen(true)}>{a.name}</button>{open && <AreaDialog a={a} onClose={() => setOpen(false)} patch={(b) => patch(`/areas/${a.id}`, b, a.name)} />}</>;
}

function AreaDialog({ a, onClose, patch }: { a: AreaRow; onClose: () => void; patch: (b: object) => Promise<unknown> }) {
  const [f, setF] = useState({ name: a.name, priority: a.priority, follow: a.follow });
  const go = (b: object) => { onClose(); void patch(b); };
  return (
    <Dialog title={a.name} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); go(f); }}>
        <p className="muted">Every category in this area follows these settings, unless it has its own.</p>
        <div className="grid">
          <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Priority"><PrioritySelect value={f.priority} inherit="Normal" onChange={(priority) => setF({ ...f, priority })} /></Field>
        </div>
        <div className="field"><span>After a task is done</span><FollowSelect value={f.follow} inherit="Same as General settings" onChange={(follow) => setF({ ...f, follow })} /></div>
        <div className="row between">
          <span className="inline"><button type="button" onClick={() => go({ paused: !a.paused })}>{a.paused ? 'Resume area' : 'Pause area'}</button><button type="button" onClick={() => go({ archived: true })}>Archive area</button></span>
          <button className="primary">Save</button>
        </div>
      </form>
    </Dialog>
  );
}

function CategoryDialog({ c, onClose, patch }: { c: Category; onClose: () => void; patch: (b: object) => Promise<unknown> }) {
  const app = useApp();
  const zone = app.state.focus.zone;
  const [f, setF] = useState({ name: c.name, areaId: c.areaId, follow: c.follow });
  const [boost, setBoost] = useState<{ priority: 'urgent' | 'high' | 'normal' | 'low'; expiresAt: number | null }>({ priority: c.override ?? 'high', expiresAt: c.overrideExpiresAt });
  const [moveTo, setMoveTo] = useState<number | null>(null);
  const go = (b: object) => { onClose(); void patch(b); };
  return (
    <Dialog title={c.name} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); go(f); }}>
        <div className="grid">
          <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Area"><select value={f.areaId} onChange={(e) => setF({ ...f, areaId: Number(e.target.value) })}>{app.catalog.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
        </div>
        <div className="field"><span>After a task is done</span><FollowSelect value={f.follow} inherit="Same as its area" onChange={(follow) => setF({ ...f, follow })} /></div>
        <div className="row end"><button className="primary">Save</button></div>
      </form>
      <h3>Temporary priority</h3>
      <div className="row">
        <PrioritySelect label="Temporary priority" value={boost.priority} onChange={(p) => setBoost({ ...boost, priority: p ?? 'normal' })} /><label className="inline">until <DateTime zone={zone} value={boost.expiresAt} onChange={(expiresAt) => setBoost({ ...boost, expiresAt })} /></label>
        <button disabled={!boost.expiresAt} onClick={() => go({ override: boost })}>Set</button>{c.override && <button className="quiet" onClick={() => go({ override: null })}>Clear</button>}
      </div>
      <h3>Pause or archive</h3>
      <div className="row">
        <button onClick={() => go({ paused: !c.ownPaused })}>{c.ownPaused ? 'Resume' : 'Pause'}</button>
        <button onClick={() => go({ archived: true, ...(moveTo ? { openTasks: moveTo } : {}) })}>Archive</button>
        <label className="inline small">moving open tasks to <CategorySelect value={moveTo} empty="Ask me" onChange={setMoveTo} /></label>
      </div>
    </Dialog>
  );
}

export function NewCategory({ areaId, onClose, onAdded }: { areaId: number; onClose: () => void; onAdded: (id: number) => void }) {
  const app = useApp();
  const [name, setName] = useState('');
  const [area, setArea] = useState(String(areaId));
  const [fresh, setFresh] = useState('');
  const save = () => app.attempt(async () => {
    const r = await api<{ id: number }>('POST', '/categories', { name: name.trim(), ...(area ? { areaId: Number(area) } : { area: fresh.trim() }) });
    await app.reloadCatalog();
    onClose();
    onAdded(r.id);
  });
  return (
    <Dialog title="New category" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name"><input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Area"><select value={area} onChange={(e) => setArea(e.target.value)}>{app.catalog.areas.filter((a) => !a.archived && a.name !== 'Inbox').map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}<option value="">New area…</option></select></Field>
        {!area && <Field label="Name of the new area"><input required maxLength={80} value={fresh} onChange={(e) => setFresh(e.target.value)} /></Field>}
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Create</button></div>
      </form>
    </Dialog>
  );
}

/** Archived areas and categories, which can be restored. */
export function Archived() {
  const { catalog } = useApp();
  const patch = usePatch();
  const items = [...catalog.areas.filter((a) => a.archived).map((a) => ({ path: `/areas/${a.id}`, name: a.name, note: 'Area' })),
    ...catalog.categories.filter((c) => c.ownArchived).map((c) => ({ path: `/categories/${c.id}`, name: c.name, note: c.area }))];
  if (!items.length) return null;
  return (
    <details><summary>Archived ({items.length})</summary><div className="sheet rows"><ul className="list">{items.map((i) => (
      <li key={i.path} className="set-row"><span className="grow">{i.name}<span className="small muted">{i.note}</span></span><button className="text-link" aria-label={`Restore ${i.name}`} onClick={() => void patch(i.path, { archived: false }, i.name)}>Restore</button></li>
    ))}</ul></div></details>
  );
}
