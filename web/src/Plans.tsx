import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, newId, type Card, type Draft, type Item, type PlanView, type Receipt, type Settings, type State } from './api.ts';
import { planNow } from './Capture.tsx';
import { moveTopics, OUTSIDE } from './move.ts';
import { CategorySelect, Dialog, Empty, Field, PrioritySelect, useApp } from './ui.tsx';

export function Plans({ id }: { id: number | null }) {
  const app = useApp();
  const [list, setList] = useState<{ plans: PlanView[]; goals: { id: number; title: string }[] } | null>(null);
  const [extend, setExtend] = useState<{ id: number; title: string } | null>(null);
  useEffect(() => { if (id === null) void app.attempt(() => api('GET', '/plans')).then((r) => r && setList(r)); /* eslint-disable-next-line */ }, [id]);
  if (id !== null) return <Plan key={id} id={id} />;
  if (!list) return <Empty>Loading…</Empty>;
  return (
    <>
      <div className="head"><h1>Plans</h1><a href="#/queue">Back to queue</a></div>
      {list.plans.length === 0 ? <Empty>No drafts. Describe a goal in the box below, such as “Give me 12 systems to design”.</Empty>
        : <ul className="list sheet">{list.plans.map((p) => <li key={p.id} className="item"><div className="grow"><a href={`#/plans/${p.id}`}>{p.draft?.goal ?? p.input}</a><p className="small muted">{p.draft ? `${p.draft.items.length} left in draft, ${p.draft.cardCount} cards` : 'Not planned yet'}</p></div></li>)}</ul>}
      {list.goals.length > 0 && <section><h2>Goals</h2><ul className="list sheet">{list.goals.map((g) => <li key={g.id} className="item"><span className="grow">{g.title}</span><button onClick={() => setExtend(g)}>Extend plan</button><button className="quiet" onClick={async () => { if (await app.act('scope', { scope: { goalId: g.id } })) location.hash = '#/'; }}>Focus on this</button></li>)}</ul></section>}
      {extend && <Extend goal={extend} onClose={() => setExtend(null)} />}
    </>
  );
}

function Extend({ goal, onClose }: { goal: { id: number; title: string }; onClose: () => void }) {
  const app = useApp();
  const [text, setText] = useState('Give me five more focused on consistency.');
  return (
    <Dialog title={`Extend “${goal.title}”`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void app.attempt(async () => { const r = await api('POST', '/captures', { text, requestId: newId(), as: 'planning' }); location.hash = `#/plans/${r.captureId}/${goal.id}`; }); }}>
        <Field label="What should it add?"><input autoFocus value={text} onChange={(e) => setText(e.target.value)} /></Field><div className="row end"><button className="primary">Continue</button></div>
      </form>
    </Dialog>
  );
}

function Plan({ id }: { id: number }) {
  const app = useApp();
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [payload, setPayload] = useState<unknown>(null);
  const [working, setWorking] = useState<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const goalId = Number(location.hash.split('/')[3]) || undefined;
  const load = useCallback(async () => { const p = await app.attempt(() => api<PlanView>('GET', `/plans/${id}`)); if (p) setPlan(p); /* eslint-disable-next-line */ }, [id]);
  useEffect(() => { void load(); api<Settings>('GET', '/settings').then(setSettings).catch(() => {}); }, [load]);
  const generate = async (engine: 'claude' | 'catalog' | 'auto') => {
    const c = new AbortController();
    setWorking(c);
    setError(null);
    try {
      const p = await api<PlanView>('POST', `/plans/${id}/generate`, { engine, goalId }, c.signal);
      setPlan(p);
      await app.refresh();
      if (p.direct && p.receipt) announce(app, p.receipt);
    } catch (e) { setError((e as Error).message); } finally { setWorking(null); }
  };
  useEffect(() => { if (planNow.delete(id)) void generate('auto'); /* eslint-disable-next-line */ }, [id]);
  if (!plan || !settings) return <Empty>Loading…</Empty>;

  const discard = () => void app.attempt(async () => { await api('DELETE', `/plans/${id}`); location.hash = '#/plans'; });
  const byHand = () => void app.attempt(async () => {
    const r = await api('POST', '/captures', { text: plan.input, requestId: newId(), as: 'task' });
    if (r.kind === 'task') { app.setState({ focus: r.focus, today: r.today }); await api('DELETE', `/plans/${id}`); location.hash = '#/queue'; app.toast({ text: `Saved to ${r.interpreted[0]}` }); }
  });

  return (
    <>
      <div className="head"><h1>{plan.draft?.goal ?? (plan.status === 'accepted' ? 'Plan added' : 'Plan this')}</h1><a href="#/plans">All plans</a></div>
      {plan.input && <p className="quote">“{plan.input}”</p>}
      {error && <p className="banner error" role="alert">{error}</p>}
      {working ? <p className="banner" role="status">Planning{plan.topics.length > 0 && ` ${plan.topics.length === 1 ? plan.topics[0] : `${plan.topics.length} topics`}`}… You can keep working, and the cards will join your queue. <button className="link" onClick={() => working.abort()}>Cancel</button></p> : plan.status !== 'accepted' && (
        <div className="actions">
          <button className={plan.draft ? '' : 'primary'} disabled={!settings.ai.enabled} onClick={() => void generate('claude')}>{plan.draft?.source === 'claude' ? 'Regenerate with Claude' : 'Plan with Claude'}</button>
          <button onClick={() => void generate('catalog')}>Use the local catalog</button>
          {!plan.draft && <button className="quiet" onClick={byHand}>Save as a task instead</button>}
          <button className="quiet" onClick={() => void app.attempt(async () => setPayload(await api('GET', `/plans/${id}/payload`)))}>See what Claude would receive</button>
          <button className="quiet" onClick={discard}>Discard</button>
        </div>
      )}
      {!settings.ai.enabled && plan.status !== 'accepted' && <p className="small muted">Claude planning is off. <a href="#/settings/general">Turn it on in Settings</a>. The local catalog covers system design and works offline.</p>}
      {plan.receipt && <p className="banner">{describe(plan.receipt)}</p>}
      {plan.status === 'accepted' && <div className="actions"><a className="button primary" href="#/">Go to focus</a><a className="button" href="#/queue">Open the queue</a>
        {!!plan.receipt?.taskIds.length && <button className="quiet" onClick={() => void moveTopics(app, plan.receipt!.taskIds, 'category').then((ok) => { if (ok) location.hash = '#/categories'; })}>Keep them in categories for now</button>}</div>}
      {plan.draft && <Editor key={JSON.stringify(plan.draft.items.map((i) => i.key))} plan={plan} setPlan={setPlan} />}
      {payload !== null && <Dialog title="This is everything Claude would receive" onClose={() => setPayload(null)}><pre className="payload">{JSON.stringify(payload, null, 2)}</pre></Dialog>}
    </>
  );
}

const describe = (r: Receipt) => [`${r.added} added as ${r.cards} cards`, r.linked.length && `already planned: ${r.linked.join(', ')}`, r.held.length && `${r.held.length} held for review`, r.remaining && `${r.remaining} still in draft`, r.missing?.length && `not planned: ${r.missing.join(', ')}`].filter(Boolean).join(' · ');
function announce(app: ReturnType<typeof useApp>, r: Receipt, queued = true) {
  app.toast({ text: `${describe(r)}${queued && r.cards && app.state.focus.scope.day ? `.${OUTSIDE.replace('It waits', 'They wait')}` : ''}`, undo: r.taskIds.length ? () => void app.attempt(async () => app.setState(await api<State>('POST', '/tasks/undo-add', { taskIds: r.taskIds }))) : undefined });
}

function Editor({ plan, setPlan }: { plan: PlanView; setPlan: (p: PlanView) => void }) {
  const app = useApp();
  const d = plan.draft!;
  const [picked, setPicked] = useState<string[]>(() => d.items.filter((i) => !i.issues.length && i.fits && i.match?.state !== 'open').map((i) => i.key));
  const [repeat, setRepeat] = useState<Record<string, 'add' | 'update'>>({});
  const command = useRef(newId());
  const save = (next: Draft) => app.attempt(async () => {
    const { goal, brief, questions, items } = next;
    setPlan(await api<PlanView>('PUT', `/plans/${plan.id}`, { plan: { goal, brief, questions, items }, cardCap: next.cardCap }));
  });
  const edit = (fn: (items: Item[]) => Item[]) => save({ ...d, items: fn(structuredClone(d.items)) });
  const accept = async (mode: 'queue' | 'start' | 'category', current?: 'keep' | 'switch', keys = picked): Promise<void> => {
    try {
      const r = await api<{ receipt: Receipt; plan: PlanView } & State>('POST', `/plans/${plan.id}/accept`, { keys, mode, current, resolutions: repeat, commandId: command.current });
      command.current = newId();
      app.setState({ focus: r.focus, today: r.today });
      setPlan(r.plan);
      void app.reloadCatalog();
      announce(app, r.receipt, mode === 'queue');
      if (mode === 'start') location.hash = '#/';
    } catch (e) {
      // A refused command stored nothing, but a changed request needs a new ID.
      command.current = newId();
      if (e instanceof ApiError && e.code === 'confirm_scope') app.confirm({ title: e.message, options: [{ label: 'Finish it first', run: () => void accept(mode, 'keep', keys) }, { label: 'Switch now', run: () => void accept(mode, 'switch', keys) }] });
      else await app.attempt(() => Promise.reject(e));
    }
  };
  const chosen = d.items.filter((i) => picked.includes(i.key));
  const minutes = chosen.flatMap((i) => i.cards).reduce((n, c) => n + c.estimateMinutes, 0);
  const budget = d.brief.budgetMinutes;
  const needs = new Map<string, string>();
  for (const i of d.items) for (const c of i.cards) needs.set(c.ref, c.title);

  return (
    <>
      {d.questions.map((q) => <p key={q} className="banner">{q}</p>)}
      {d.notes.map((n) => <p key={n} className="banner">{n}</p>)}
      {d.brief.assumptions.length > 0 && <ul className="small muted assume">{d.brief.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>}
      <p>{d.items.length} exercise{d.items.length === 1 ? '' : 's'}, {d.cardCount} cards, {d.totalMinutes} minutes. {[...new Set(d.items.flatMap((i) => i.tags))].length > 0 && <span className="muted">Covers {[...new Set(d.items.flatMap((i) => i.tags))].join(', ')}.</span>}</p>
      <div className="row between"><strong>{chosen.length} selected, {budget ? `${minutes} of ${budget} minutes` : `${minutes} minutes`}</strong>{budget && <strong>{minutes > budget ? `${minutes - budget} min over` : minutes < budget ? `${budget - minutes} min free` : 'Fits exactly'}</strong>}</div>
      <div className="budget" aria-hidden="true">{chosen.map((i) => <span key={i.key} style={{ width: `calc(${(i.cards.reduce((n, c) => n + c.estimateMinutes, 0) / Math.max(budget ?? 0, minutes, 1)) * 100}% - 3px)` }} />)}</div>
      <div className="actions">
        <button className="primary" disabled={!chosen.length} onClick={() => void accept('start')}>Start this plan</button>
        <button disabled={!chosen.length} onClick={() => void accept('queue')}>Add to queue</button>
        <button disabled={!chosen.length} onClick={() => void accept('category')}>Keep in categories</button>
        <button className="quiet" onClick={() => void accept('queue', undefined, d.items.map((i) => i.key))}>Add all</button>
        <a href="#/plans">Keep as draft</a>
      </div>
      <ul className="list sheet">
        {d.items.map((i, n) => (
          <li key={i.key} className="item block">
            <div className="row between">
              <label className="check"><input type="checkbox" checked={picked.includes(i.key)} onChange={() => setPicked((p) => (p.includes(i.key) ? p.filter((k) => k !== i.key) : [...p, i.key]))} /><strong>{i.title}</strong></label>
              <span className="inline">
                <button className="quiet" aria-label={`Move ${i.title} up`} disabled={!n} onClick={() => void edit((x) => { [x[n - 1], x[n]] = [x[n]!, x[n - 1]!]; return x; })}>↑</button>
                <button className="quiet" aria-label={`Move ${i.title} down`} disabled={n === d.items.length - 1} onClick={() => void edit((x) => { [x[n + 1], x[n]] = [x[n]!, x[n + 1]!]; return x; })}>↓</button>
                <button className="quiet" onClick={() => {
                  const refs = new Set(i.cards.map((c) => c.ref));
                  const broken = d.items.filter((x) => x !== i && x.cards.some((c) => c.dependsOn.some((r) => refs.has(r))));
                  const run = () => void edit((x) => x.filter((_, k) => k !== n).map((o) => ({ ...o, cards: o.cards.map((c) => ({ ...c, dependsOn: c.dependsOn.filter((r) => !refs.has(r)) })) })));
                  if (broken.length) app.confirm({ title: `${broken.map((b) => b.title).join(', ')} depends on this. Delete it and drop the dependency?`, options: [{ label: 'Delete', run }] });
                  else run();
                }}>Delete</button>
              </span>
            </div>
            <p className="small muted">{i.category.replace('/', ' / ')}{i.tags.length > 0 && ` · ${i.tags.join(', ')}`}{i.reason && ` · ${i.reason}`}</p>
            {!i.categoryId && <label className="inline">Category <CategorySelect value={null} empty="Choose…" onChange={(c) => { const cat = app.catalog.categories.find((x) => x.id === c); if (cat) void edit((x) => { x[n]!.category = cat.path; return x; }); }} /></label>}
            {i.match?.state === 'open' && <p className="note">Already in your queue as “{i.match.title}”. <label className="check"><input type="checkbox" checked={repeat[i.key] === 'add'} onChange={(e) => setRepeat(e.target.checked ? { ...repeat, [i.key]: 'add' } : {})} /> Add separately</label></p>}
            {i.issues.length > 0 && <ul className="note">{i.issues.map((x) => <li key={x}>{x}</li>)}</ul>}
            {i.scope === 'uncertain' && <button className="link" onClick={() => void edit((x) => { x[n]!.scope = 'in'; return x; })}>It belongs in this plan</button>}
            {i.match?.state === 'done' && <label className="check"><input type="checkbox" checked={repeat[i.key] === 'add'} onChange={(e) => setRepeat(e.target.checked ? { ...repeat, [i.key]: 'add' } : {})} /> Add it as a repeat</label>}
            {!i.fits && !i.issues.length && <p className="small muted">Does not fit your time budget.</p>}
            <ol className="cards">{i.cards.map((c, m) => <CardRow key={c.ref} c={c} last={m === i.cards.length - 1} needs={c.dependsOn.filter((r) => !i.cards.some((x) => x.ref === r)).map((r) => needs.get(r)!)} change={(fn) => void edit((x) => { x[n]!.cards = fn(x[n]!.cards, m, x); return x; })} />)}</ol>
          </li>
        ))}
      </ul>
    </>
  );
}

type Change = (cards: Card[], index: number, items: Item[]) => Card[];
function CardRow({ c, last, needs, change }: { c: Card; last: boolean; needs: string[]; change: (fn: Change) => void }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(c);
  if (editing) {
    return (
      <li><form className="stack" onSubmit={(e) => { e.preventDefault(); setEditing(false); change((x, i) => { x[i] = form; return x; }); }}>
        <Field label="Task"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
        <Field label="Done when"><input required value={form.doneWhen} onChange={(e) => setForm({ ...form, doneWhen: e.target.value })} /></Field>
        <div className="grid"><Field label="Minutes"><input type="number" min={1} required value={form.estimateMinutes} onChange={(e) => setForm({ ...form, estimateMinutes: Number(e.target.value) })} /></Field><Field label="Priority"><PrioritySelect value={form.priority} onChange={(priority) => setForm({ ...form, priority })} /></Field></div>
        <div className="row"><button className="primary">Save</button><button type="button" onClick={() => { setForm(c); setEditing(false); }}>Cancel</button></div>
      </form></li>
    );
  }
  const by = (n: number): Change => (cards, i) => { cards[i] = { ...c, estimateMinutes: Math.max(5, c.estimateMinutes + n) }; return cards; };
  const split: Change = (cards, i) => {
    const a = Math.ceil(c.estimateMinutes / 2);
    const ref = `${c.ref}-${crypto.randomUUID().slice(0, 6)}`;
    // Later cards relied on the finished work, so they now follow the second half.
    const rest = cards.map((x) => ({ ...x, dependsOn: x.dependsOn.map((r) => (r === c.ref ? ref : r)) }));
    rest.splice(i, 1, { ...c, estimateMinutes: a }, { ...c, ref, title: `${c.title} (continued)`, estimateMinutes: c.estimateMinutes - a, checklist: [], dependsOn: [c.ref] });
    return rest;
  };
  const merge: Change = (cards, i, items) => {
    const next = cards[i + 1]!;
    for (const x of items.flatMap((o) => o.cards)) x.dependsOn = [...new Set(x.dependsOn.map((r) => (r === next.ref ? c.ref : r)))];
    const joined = { ...c, estimateMinutes: c.estimateMinutes + next.estimateMinutes, doneWhen: [...new Set([c.doneWhen, next.doneWhen])].join('. '), checklist: [...c.checklist, ...next.checklist], dependsOn: [...new Set([...c.dependsOn, ...next.dependsOn])].filter((r) => r !== c.ref) };
    cards.splice(i, 2, joined);
    return cards;
  };
  return (
    <li>
      <div className="grow">
        <strong>{c.title}</strong>
        <p className="muted">Done when: {c.doneWhen}{c.partTitle && ` Part ${c.part}, ${c.partTitle}.`}{c.priority && ` Priority: ${c.priority}.`}{needs.length > 0 && ` Opens after “${needs.join('”, “')}”.`}</p>
        <span className="inline"><button className="link" onClick={() => setEditing(true)}>Edit</button>{c.estimateMinutes > 1 && <button className="link" onClick={() => change(split)}>Split</button>}{!last && <button className="link" onClick={() => change(merge)}>Merge with next</button>}</span>
      </div>
      <span className="stepper"><button aria-label={`Five minutes less for ${c.title}`} disabled={c.estimateMinutes <= 5} onClick={() => change(by(-5))}>−</button><span>{c.estimateMinutes} min</span><button aria-label={`Five minutes more for ${c.title}`} onClick={() => change(by(5))}>+</button></span>
    </li>
  );
}
