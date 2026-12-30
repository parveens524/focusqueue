import { useCallback, useEffect, useRef, useState } from 'react';
import { api, newId, type Shelf, type State, type Topic } from './api.ts';
import { moveTopics } from './move.ts';
import { TaskDialog } from './Queue.tsx';
import { Dot, Empty, formatWhen, useApp } from './ui.tsx';

/** Each category as a shelf: what is kept there on one side, what is in the queue on the other. */
export function Categories({ id }: { id: number | null }) {
  const app = useApp();
  const [shelves, setShelves] = useState<Shelf[] | null>(null);
  const load = useCallback(async () => {
    const r = await app.attempt(() => api<{ shelves: Shelf[] }>('GET', '/shelves'));
    if (r) setShelves(r.shelves);
    // eslint-disable-next-line
  }, []);
  useEffect(() => { void load(); }, [load, app.state.focus.revision]);
  const shelf = shelves && (shelves.find((s) => s.id === id) ?? shelves.find((s) => s.kept.length) ?? shelves.find((s) => s.queued.length) ?? shelves[0]!);
  // On a phone the categories are one sideways strip, so bring the open one into it.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const open = nav.current?.querySelector<HTMLElement>('[aria-current]');
    if (open) nav.current!.scrollLeft = open.offsetLeft - 16;
  }, [shelf?.id]);
  if (!shelf) return <Empty>Loading…</Empty>;
  return (
    <>
      <div className="head"><div><h1>Categories</h1><p className="lead">Keep every topic here, and pull what you want to work on into your queue.</p></div></div>
      <div className="shelves">
        <nav ref={nav} aria-label="Categories" className="shelf-nav">
          {shelves.map((s) => (
            <a key={s.id} href={`#/categories/${s.id}`} aria-current={s === shelf ? 'true' : undefined}>
              <Dot area={s.area} /><span className="grow">{s.name}</span>
              <span className="count" title={`${s.queued.length} in your queue, ${s.kept.length} kept here`}>{s.queued.length}<span aria-hidden="true"> / </span><span className="sr-only"> queued of </span>{s.queued.length + s.kept.length}</span>
            </a>
          ))}
          <a href="#/settings/areas" className="more">Edit categories</a>
        </nav>
        <Contents key={shelf.id} shelf={shelf} reload={load} />
      </div>
    </>
  );
}

function Contents({ shelf, reload }: { shelf: Shelf; reload: () => Promise<void> }) {
  const app = useApp();
  const [editing, setEditing] = useState<number | null>(null);
  return (
    <div className="shelf">
      <AddTopics shelf={shelf} reload={reload} />
      {shelf.paused && <p className="banner warn">This category is paused, so nothing in it is offered. <a href="#/settings/areas">Change that in Settings</a></p>}
      <div className="sides">
        <Side title={`In ${shelf.name}`} topics={shelf.kept} to="queue" edit={setEditing} empty={shelf.queued.length ? 'Everything here is in your queue.' : 'No topics yet. Add some above.'} />
        <Side title="In your queue" topics={shelf.queued} to="category" edit={setEditing} empty="Nothing from this category yet." />
      </div>
      {shelf.doneCount > 0 && <details><summary>Finished ({shelf.doneCount})</summary><ul className="list">{shelf.done.map((t) => <li key={t.key} className="item muted">{t.title}</li>)}</ul></details>}
      {editing && <TaskDialog id={editing} onClose={() => { setEditing(null); void app.refresh(); void reload(); }} />}
    </div>
  );
}

function AddTopics({ shelf, reload }: { shelf: Shelf; reload: () => Promise<void> }) {
  const app = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const count = text.split('\n').filter((l) => l.trim()).length;
  const add = async () => {
    if (!count || busy) return;
    setBusy(true);
    const r = await app.attempt(() => api<{ taskIds: number[]; skipped: string[] } & State>('POST', `/categories/${shelf.id}/topics`, { text, commandId: newId() }));
    setBusy(false);
    if (!r) return;
    setText('');
    app.setState({ focus: r.focus, today: r.today });
    await reload();
    app.toast({
      text: `${r.taskIds.length} added to ${shelf.name}.${r.skipped.length ? ` Already there: ${r.skipped.join(', ')}.` : ''}`,
      undo: r.taskIds.length ? () => void app.attempt(async () => { app.setState(await api<State>('POST', '/tasks/undo-add', { taskIds: r.taskIds })); await reload(); }) : undefined,
    });
  };
  return (
    <form className="add-topics" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <textarea rows={1} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Add topics to ${shelf.name}, one per line. Shift and Enter starts a new line.`} placeholder={`Add topics to ${shelf.name}, one per line`}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void add(); } }} />
      <button className="soft" disabled={busy}>{count > 1 ? `Add ${count}` : 'Add'}</button>
    </form>
  );
}

const FEW = 10;

function Side({ title, topics, to, edit, empty }: { title: string; topics: Topic[]; to: 'queue' | 'category'; edit: (id: number) => void; empty: string }) {
  const app = useApp();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const free = topics.filter((t) => !t.fixed);
  const chosen = free.filter((t) => picked.includes(t.key));
  const move = async (list: Topic[]) => {
    if (busy) return;
    setBusy(true);
    if (await moveTopics(app, list.flatMap((t) => t.taskIds), to, list[0]!.title)) setPicked([]);
    setBusy(false);
  };
  const verb = to === 'queue' ? 'Add to queue' : 'Put back';
  return (
    <section className="sheet side-list" aria-label={title}>
      <div className="side-head">
        <h2>{title} <span className="muted">{topics.length}</span></h2>
        {free.length > 1 && <div className="inline">
          {chosen.length > 0 ? <>
            <button className="link" onClick={() => setPicked([])}>Clear</button>
            <button className="primary" disabled={busy} onClick={() => void move(chosen)}>{to === 'queue' ? `Add ${chosen.length} to queue` : `Put ${chosen.length} back`}</button>
          </> : <>
            {free.length > FEW && <button className="link" onClick={() => setPicked(free.slice(0, FEW).map((t) => t.key))}>Select first {FEW}</button>}
            <button className="link" onClick={() => setPicked(free.map((t) => t.key))}>Select all</button>
          </>}
        </div>}
      </div>
      {topics.length === 0 ? <Empty>{empty}</Empty> : <ul className="list">{topics.map((t) => (
        <li key={t.key} className="item topic">
          {t.fixed ? <span className="spacer" /> : <input type="checkbox" checked={picked.includes(t.key)} aria-label={`Select ${t.title}`} onChange={() => setPicked((p) => (p.includes(t.key) ? p.filter((k) => k !== t.key) : [...p, t.key]))} />}
          <div className="grow">
            <button className="title" onClick={() => edit(t.taskIds[0]!)}>{t.title}</button>
            <Details t={t} zone={app.state.focus.zone} />
          </div>
          {!t.fixed && <button className={to === 'queue' ? 'wash' : 'soft'} disabled={busy} aria-label={`${verb}: ${t.title}`} onClick={() => void move([t])}>{verb}</button>}
        </li>
      ))}</ul>}
    </section>
  );
}

function Details({ t, zone }: { t: Topic; zone: string }) {
  const text = [
    t.cards > 1 && (t.done ? `${t.done} of ${t.cards} cards done` : `${t.cards} cards`), t.minutes > 0 && `${t.minutes} min`,
    t.dueAt && `due ${formatWhen(t.dueAt, zone)}`, t.fixed && 'routine', t.state,
  ].filter(Boolean).join(', ');
  return text ? <p className="small muted">{text}</p> : null;
}
