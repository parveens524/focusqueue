import { useCallback, useEffect, useRef, useState } from 'react';
import { Blogs } from './Blogs.tsx';
import { api, newId, type Shelf, type State, type Topic } from './api.ts';
import { moveTopics } from './move.ts';
import { Dot, Empty, formatWhen, hue, useApp } from './ui.tsx';
import { humanDuration, MINUTE } from '../../server/time.ts';

const to = (id: number, sub?: string | null) => `#/categories/${id}${sub ? `/${encodeURIComponent(sub)}` : ''}`;
const Chevron = ({ open }: { open: boolean }) => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={open ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'} /></svg>;
const NONE = 'No subcategory';

/** Every category with its topics, grouped by subcategory. Each topic can be queued, or kept for later. */
export function Categories({ id, sub }: { id: number | null; sub: string | null }) {
  const app = useApp();
  const [shelves, setShelves] = useState<Shelf[] | null>(null);
  const [folded, setFolded] = useState<string[]>([]);
  const [naming, setNaming] = useState<'category' | 'sub' | null>(null);
  const load = useCallback(async () => {
    const r = await app.attempt(() => api<{ shelves: Shelf[] }>('GET', '/shelves'));
    if (r) setShelves(r.shelves);
    // eslint-disable-next-line
  }, []);
  useEffect(() => { void load(); }, [load, app.state]);
  const shelf = shelves && (shelves.find((s) => s.id === id) ?? shelves.find((s) => s.kept.length) ?? shelves.find((s) => s.queued.length) ?? shelves[0]!);
  // The add box below reads the category from the address.
  useEffect(() => { if (shelf && shelf.id !== id) location.replace(to(shelf.id)); }, [shelf?.id, id]);
  useEffect(() => setNaming(null), [id, sub]);
  // On a phone the categories are one sideways strip, so bring the open one into it.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const open = nav.current?.querySelector<HTMLElement>('[aria-current]');
    if (open) nav.current!.scrollLeft += open.getBoundingClientRect().left - nav.current!.getBoundingClientRect().left;
  }, [shelf?.id, sub]);
  if (!shelf) return <Empty>Loading…</Empty>;

  const fold = (key: string) => setFolded((f) => (f.includes(key) ? f.filter((k) => k !== key) : [...f, key]));
  const blog = sub !== null && shelf.blogs?.includes(sub) ? sub : null;
  const open = sub !== null && shelf.subcategories.includes(sub) ? sub : null;
  const here = open ? shelf.topics.filter((t) => t.sub === open) : shelf.topics;
  const queued = here.filter((t) => t.place === 'queue').length;
  const minutes = here.reduce((n, t) => n + t.minutes, 0);
  // The posts of a blog are listed by Blogs; anything else kept with them is a normal topic.
  const topics = shelf.topics.filter((t) => !t.post);
  const loose = topics.filter((t) => !t.sub);
  const groups: [string, Topic[]][] = open ? [['', here]]
    : [...(loose.length ? [[shelf.subcategories.length ? NONE : '', loose] as [string, Topic[]]] : []), ...shelf.subcategories.map((s): [string, Topic[]] => [s, topics.filter((t) => t.sub === s)])];
  const saveSubs = (names: string[]) => app.attempt(async () => { await api('PATCH', `/categories/${shelf.id}`, { subcategories: names }); await load(); return true; });
  const create = async (name: string) => {
    if (naming === 'sub') {
      if (await saveSubs([...shelf.subcategories, name])) location.hash = to(shelf.id, name);
      return;
    }
    const areaId = app.catalog.categories.find((c) => c.id === shelf.id)!.areaId;
    const r = await app.attempt(async () => { const x = await api<{ id: number }>('POST', '/categories', { name, areaId }); await app.reloadCatalog(); await load(); return x; });
    if (r) location.hash = to(r.id);
  };

  return (
    <div className="shelves">
      <nav ref={nav} aria-label="Categories" className="rail">
        {[...Map.groupBy(shelves!, (s) => s.area)].map(([area, list]) => (
          <div key={area} className="rail-area">
            <span className="rail-name"><Dot area={area} />{area}</span>
            {list.map((s) => {
              const shown = !folded.includes(`rail${s.id}`);
              return (
                <div key={s.id} className="rail-cat">
                  {s.subcategories.length > 0 && <button className="rail-fold" aria-expanded={shown} aria-label={`Subcategories of ${s.name}`} onClick={() => fold(`rail${s.id}`)}><Chevron open={shown} /></button>}
                  <a href={to(s.id)} aria-current={s === shelf && !open && !blog ? 'page' : undefined} data-here={s === shelf || undefined}><span className="grow">{s.name}</span>{s.topics.length > 0 && !s.blogs && <span className="count">{s.topics.length}</span>}</a>
                  {s === shelf && s.blogs?.map((name) => <a key={name} className="rail-sub" href={to(s.id, name)} aria-current={blog === name ? 'page' : undefined}><span className="grow">{name}</span></a>)}
                  {shown && s.subcategories.map((name) => <a key={name} className="rail-sub" href={to(s.id, name)} aria-current={s === shelf && open === name ? 'page' : undefined}><span className="grow">{name}</span><span className="count">{s.topics.filter((t) => t.sub === name).length || ''}</span></a>)}
                </div>
              );
            })}
          </div>
        ))}
        {naming !== 'category' && <button className="text-link" onClick={() => setNaming('category')}>New category</button>}
      </nav>

      {shelf.blogs && !open ? <div className="shelf">
        <Blogs key={blog ?? ''} title={shelf.name} from={blog} all={to(shelf.id)} changed={load} />
        {naming === 'category' && <NameBox label={`Name a category in ${shelf.area}`} create={create} cancel={() => setNaming(null)} />}
        {shelf.paused && <p className="banner warn">This category is paused, so nothing in it is offered. <a href="#/settings/areas">Change that in Settings</a></p>}
        {!blog && topics.length > 0 && groups.map(([name, list]) => <Group key={name} name={name || 'Other topics'} topics={list} shelf={shelf} open={!folded.includes(`${shelf.id}/${name}`)} fold={() => fold(`${shelf.id}/${name}`)} reload={load} />)}
      </div> : <div className="shelf">
        <div className="head">
          <div>{open && <a className="crumb" href={to(shelf.id)}>{shelf.name} /</a>}<h1>{open ?? shelf.name}</h1>
            <p className="muted">{here.length ? `${here.length} topic${here.length === 1 ? '' : 's'}${minutes ? `, ${humanDuration(minutes * MINUTE)} ${here.every((t) => t.minutes) ? 'left' : 'estimated so far'}` : ''}${queued ? `. ${queued} in your queue` : ''}` : 'Nothing saved here yet'}</p></div>
          {!open && naming !== 'sub' && shelf.name !== 'Inbox' && <button className="text-link" onClick={() => setNaming('sub')}>New subcategory</button>}
        </div>
        {naming && <NameBox key={naming} label={naming === 'sub' ? `Name a subcategory of ${shelf.name}` : `Name a category in ${shelf.area}`} create={create} cancel={() => setNaming(null)} />}
        {shelf.paused && <p className="banner warn">This category is paused, so nothing in it is offered. <a href="#/settings/areas">Change that in Settings</a></p>}
        {groups.length === 0 || (open && !here.length) ? <div className="sheet empty-shelf"><h2>No topics here yet</h2><p className="muted">Add the first one in the box below. It stays here until you queue it.</p>{open && <button className="text-link danger" onClick={() => void saveSubs(shelf.subcategories.filter((s) => s !== open)).then((ok) => { if (ok) location.hash = to(shelf.id); })}>Remove this subcategory</button>}</div>
          : groups.map(([name, topics]) => <Group key={name} name={name} topics={topics} shelf={shelf} open={!folded.includes(`${shelf.id}/${name}`)} fold={() => fold(`${shelf.id}/${name}`)} reload={load} />)}
        {!open && shelf.doneCount > 0 && <details><summary>Finished ({shelf.doneCount})</summary><ul className="list">{shelf.done.map((t) => <li key={t.key} className="item muted">{t.title}</li>)}</ul></details>}
      </div>}
    </div>
  );
}

function NameBox({ label, create, cancel }: { label: string; create: (name: string) => Promise<void>; cancel: () => void }) {
  const [name, setName] = useState('');
  return (
    <form className="capture name-box" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create(name.trim()); }} onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }}>
      <input autoFocus maxLength={80} aria-label={label} placeholder={label} value={name} onChange={(e) => setName(e.target.value)} />
      <button type="button" className="quiet muted" onClick={cancel}>Cancel</button><button className="primary">Create</button>
    </form>
  );
}

const FEW = 10;

function Group({ name, topics, shelf, open, fold, reload }: { name: string; topics: Topic[]; shelf: Shelf; open: boolean; fold: () => void; reload: () => Promise<void> }) {
  const app = useApp();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const free = topics.filter((t) => t.place === 'category');
  const move = async (list: Topic[], place: 'queue' | 'category') => {
    if (busy) return;
    setBusy(true);
    await moveTopics(app, list.flatMap((t) => t.taskIds), place, list[0]!.title);
    setBusy(false);
  };
  const bulk = free.length > 1 && <span className="inline">
    {free.length > FEW && <button className="text-link" disabled={busy} onClick={() => void move(free.slice(0, FEW), 'queue')}>Queue {FEW}</button>}
    <button className="text-link" disabled={busy} onClick={() => void move(free, 'queue')}>Queue all</button></span>;
  return (
    <section className={`sheet topics a-${hue(shelf.area)}`} aria-label={name || shelf.name}>
      {(name || bulk) && <div className="group-head">
        {name ? <h2><button aria-expanded={open} onClick={fold}><Chevron open={open} /><span>{name} <span className="muted small">{topics.length || ''}</span></span></button></h2> : <span className="muted small">{free.length} not queued</span>}
        {(open || !name) && bulk}
      </div>}
      {(open || !name) && (topics.length ? <ul className="list">{topics.map((t) => (
        <TopicRow key={t.key} t={t} shelf={shelf} expanded={expanded === t.key} toggle={() => setExpanded(expanded === t.key ? null : t.key)} move={move} busy={busy} reload={reload} />
      ))}</ul> : <p className="muted none">Nothing in here yet. <button className="link" onClick={() => void app.attempt(async () => { await api('PATCH', `/categories/${shelf.id}`, { subcategories: shelf.subcategories.filter((s) => s !== name) }); await reload(); })}>Remove it</button></p>)}
    </section>
  );
}

function TopicRow({ t, shelf, expanded, toggle, move, busy, reload }: { t: Topic; shelf: Shelf; expanded: boolean; toggle: () => void; move: (list: Topic[], place: 'queue' | 'category') => Promise<void>; busy: boolean; reload: () => Promise<void> }) {
  const app = useApp();
  const zone = app.state.focus.zone;
  const queued = t.place === 'queue';
  const now = !!app.state.focus.current && t.taskIds.includes(app.state.focus.current.id);
  const meta = [t.cards > 1 && (t.done ? `${t.done} of ${t.cards} cards` : `${t.cards} cards`), t.minutes > 0 && humanDuration(t.minutes * MINUTE)].filter(Boolean).join(', ');
  const note = [t.dueAt && `Due ${formatWhen(t.dueAt, zone)}`, !now && t.state].filter(Boolean).join('. ');
  const file = (sub: string | null) => app.attempt(async () => {
    const send = async (s: string | null) => { await api('POST', `/categories/${shelf.id}/file`, { keys: [t.key], sub: s }); await reload(); };
    await send(sub);
    app.toast({ text: `Moved “${t.title}” to ${sub ?? shelf.name}.`, undo: () => void app.attempt(() => send(t.sub)) });
  });
  const remove = async () => {
    if (now) return app.toast({ text: 'This is your current task. Finish it or choose Not now first.' });
    const gone: number[] = [];
    for (const id of t.taskIds) { if (!await app.act('cancel', {}, id)) break; gone.push(id); }
    if (gone.length) app.toast({ text: `Removed “${t.title}”.`, undo: () => void (async () => { for (const id of gone) await app.act('reopen', {}, id); })() });
  };
  const others = [...shelf.subcategories, null].filter((s) => s !== t.sub);
  return (
    <li>
      <div className="topic">
        <button className="topic-main" aria-expanded={expanded} onClick={toggle}>
          <span className="topic-title"><span>{t.title}</span>{note && <span className="muted small">{note}</span>}</span>
          {meta && <span className="topic-meta"><span className="muted small">{meta}</span>{t.cards > 1 && <span className="cards-done" aria-hidden="true">{Array.from({ length: Math.min(t.cards, 9) }, (_, n) => <span key={n} className={n < t.done * Math.min(t.cards, 9) / t.cards ? 'on' : ''} />)}</span>}</span>}
        </button>
        {now ? <a className="button queue-it on" href="#/">On now</a> : t.fixed ? <span className="queue-it routine muted small">Routine</span>
          : <button className={`queue-it ${queued ? 'on' : ''}`} aria-pressed={queued} aria-label={`${queued ? 'Queued' : 'Queue'}: ${t.title}`} title={queued ? `Put it back in ${shelf.name}` : 'Add it to your queue'} disabled={busy} onClick={() => void move([t], queued ? 'category' : 'queue')}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={queued ? 'M2.5 7.5l3 3 6-7' : 'M7 2v10M2 7h10'} /></svg>{queued ? 'Queued' : 'Queue'}</button>}
      </div>
      {expanded && <div className="drawer">
        {shelf.subcategories.length > 0 && <><span className="muted">Move to</span>{others.map((s) => <button key={s ?? ''} className="pill" onClick={() => void file(s)}>{s ?? NONE}</button>)}</>}
        <a className="text-link" href={`#/edit/task/${t.taskIds[0]}`}>Edit{t.cards > 1 ? ' next card' : ' topic and steps'}</a>
        {!t.fixed && <button className="text-link danger last" onClick={() => void remove()}>Remove topic</button>}
      </div>}
    </li>
  );
}

/** The add box of the category on screen. A pasted list adds one topic per line. */
export function AddTopics({ id, sub }: { id: number; sub: string | null }) {
  const app = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const category = app.catalog.categories.find((c) => c.id === id);
  if (!category) return null;
  const place = sub ?? category.name;
  const count = text.split('\n').filter((l) => l.trim()).length;
  const add = async () => {
    if (!count || busy) return;
    setBusy(true);
    const r = await app.attempt(() => api<{ taskIds: number[]; skipped: string[] } & State>('POST', `/categories/${id}/topics`, { text, sub, commandId: newId() }));
    setBusy(false);
    if (!r) return;
    setText('');
    app.setState({ focus: r.focus, today: r.today });
    app.toast({
      text: `${r.taskIds.length} added to ${place}.${r.skipped.length ? ` Already there: ${r.skipped.join(', ')}.` : ''}`,
      undo: r.taskIds.length ? () => void app.attempt(async () => app.setState(await api<State>('POST', '/tasks/undo-add', { taskIds: r.taskIds }))) : undefined,
    });
  };
  return (
    <form className="capture" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <textarea rows={1} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Add topics to ${place}, one per line. Shift and Enter starts a new line.`} placeholder={`Add a topic to ${place}, or paste a list`}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void add(); } }} />
      <button className={count ? 'go' : 'soft'} disabled={busy}>{count > 1 ? `Add ${count}` : 'Add'}</button>
    </form>
  );
}
