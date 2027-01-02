import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, newId, type Article, type ReadingView } from './api.ts';
import { Empty, Field, safeLink, shortDate, useApp } from './ui.tsx';
import { localDate } from '../../server/time.ts';

/** One post a day: today's, the ones chosen to come next, then everything else with the newest first. */
export function Blogs() {
  const app = useApp();
  const { focus } = app.state;
  const [v, setV] = useState<ReadingView | null>(null);
  const [from, setFrom] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [shown, setShown] = useState(20);
  const [every, setEvery] = useState(false);
  const [checking, setChecking] = useState(false);
  const load = useCallback(async () => { const r = await app.attempt(() => api<ReadingView>('GET', '/reading')); if (r) setV(r); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load, focus.revision]);
  if (!v) return <Empty>Loading…</Empty>;

  const send = (method: 'POST' | 'PATCH', path: string, body: object) => app.attempt(async () => {
    const r = await api<ReadingView & { result?: { today: boolean; replaced: number | null } }>(method, path, body);
    setV(r);
    await app.refresh();
    return r;
  });
  const order = (a: Article, to: 'top' | 'up' | 'down' | 'remove') => send('POST', `/articles/${a.id}/order`, { to });
  const next = async (a: Article) => { if (await order(a, 'top')) app.toast({ text: `“${a.title}” comes next.`, undo: () => void order(a, 'remove') }); };
  const today = async (a: Article) => {
    const r = await send('POST', `/articles/${a.id}/today`, { commandId: newId() });
    if (!r) return;
    const old = r.result!.replaced;
    app.toast(r.result!.today ? { text: `Today’s post is “${a.title}”.`, undo: old ? () => void send('POST', `/articles/${old}/today`, { commandId: newId() }) : undefined }
      : { text: `${r.today?.status === 'done' ? 'You have read today’s post, so' : 'There is no reading today, so'} “${a.title}” comes next.` });
  };
  const skip = async (a: Article) => { if (await send('PATCH', `/articles/${a.id}`, { state: 'dismissed' })) app.toast({ text: `Skipped “${a.title}”.`, undo: () => void send('PATCH', `/articles/${a.id}`, { state: 'unread' }) }); };
  const check = (body: object) => {
    setChecking(true);
    void app.attempt(async () => {
      const r = await api('POST', '/reading/refresh', body);
      setV(r);
      await app.refresh();
      const failed = r.results.filter((x: any) => !x.ok).map((x: any) => x.name);
      const added = r.results.reduce((n: number, x: any) => n + x.added, 0);
      app.toast({ text: `${added} new post${added === 1 ? '' : 's'}.${failed.length ? ` Could not reach ${failed.join(', ')}.` : ''}` });
    }).finally(() => setChecking(false));
  };

  const on = v.sources.filter((s) => s.enabled);
  const all = (every ? [...v.latest, ...v.offTopic].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)) : v.latest).filter((a) => !from || a.publisher === from);
  const hidden = v.offTopic.filter((a) => !from || a.publisher === from).length;
  const row = (a: Article) => ({ a, zone: focus.zone, open: open === a.id, toggle: () => setOpen(open === a.id ? null : a.id) });
  const actions = (a: Article) => <><button className="text-link" onClick={() => void today(a)}>Read today</button><button className="text-link danger last" onClick={() => void skip(a)}>Skip this post</button></>;
  const t = v.today;
  const now = t?.article;

  return (
    <>
      <div className="head"><div><h1>Blogs</h1><p className="muted">One post a day, newest first. Choose “Read next” to change the order.</p></div>
        <div className="inline"><a className="text-link" href="#/settings/reading">{on.length} blog{on.length === 1 ? '' : 's'} on</a><button disabled={checking || !on.length} onClick={() => check({ force: true })}>{checking ? 'Fetching…' : 'Get new posts'}</button></div></div>

      {on.length === 0 && <section className="panel"><h2>Turn on your blogs</h2><p>This checks {v.sources.filter((s) => s.feedUrl).length} engineering blogs and turns on each one that answers.</p><button className="primary" disabled={checking} onClick={() => check({ verifyAll: true })}>{checking ? 'Checking…' : 'Turn on all blogs'}</button></section>}

      <section className="sheet rows" aria-labelledby="blog-today"><h2 id="blog-today">Today</h2>
        {!t ? <div className="q-row"><p className="q-text muted">The daily reading target is off.</p><button className="start" onClick={() => void app.attempt(async () => { await api('PATCH', '/daily-plan/reading', { enabled: true }); await load(); await app.refresh(); })}>Turn on</button></div>
          : !now ? <p className="muted">{t.status === 'deferred' ? t.reason : 'No post is waiting. Turn on a blog, or add a post below.'}</p>
          : <div className="q-row"><span className="q-text"><span className="q-title"><span>{safeLink(now.url) ? <a href={safeLink(now.url)!} target="_blank" rel="noreferrer noopener">{now.title}</a> : now.title}</span><Meta a={now} zone={focus.zone} /></span>{t.status === 'deferred' && <span className="why small muted">{t.reason}</span>}</span>
            {t.status === 'done' ? <span className="badge s-done">Done</span> : focus.current?.id === t.taskId ? <a className="button start on" href="#/">Open</a>
              : t.status === 'planned' && <button className="start" aria-label={`Start reading ${now.title}`} onClick={() => void app.act('choose', {}, t.taskId!).then((r) => { if (r) location.hash = '#/'; })}>Start</button>}</div>}
      </section>

      {v.next.length > 0 && <section className="sheet rows" aria-labelledby="blog-next"><h2 id="blog-next">Up next</h2>
        <ul className="list">{v.next.map((a, n) => (
          <Post key={a.id} {...row(a)} number={n + 1} button={<span className="inline"><button className="quiet" aria-label={`Move up: ${a.title}`} disabled={n === 0} onClick={() => void order(a, 'up')}>↑</button><button className="quiet" aria-label={`Move down: ${a.title}`} disabled={n === v.next.length - 1} onClick={() => void order(a, 'down')}>↓</button></span>}>
            <button className="text-link" onClick={() => void order(a, 'remove')}>Take out of Up next</button>{actions(a)}
          </Post>
        ))}</ul></section>}

      <section className="sheet rows" aria-labelledby="blog-new">
        <div className="group-head"><h2 id="blog-new">Newest</h2>
          {on.length > 1 && <select aria-label="Blog" value={from} onChange={(e) => { setFrom(e.target.value); setShown(20); }}><option value="">Every blog</option>{on.map((s) => <option key={s.name}>{s.name}</option>)}</select>}</div>
        {all.length === 0 ? <Empty>{hidden ? 'No post here matches your topics.' : 'No posts are waiting.'}</Empty>
          : <ul className="list">{all.slice(0, shown).map((a) => <Post key={a.id} {...row(a)} button={<button className="start" aria-label={`Read next: ${a.title}`} onClick={() => void next(a)}>Read next</button>}>{actions(a)}</Post>)}</ul>}
        <div className="row">
          {all.length > shown && <button className="text-link" onClick={() => setShown(shown + 20)}>Show more</button>}
          {hidden > 0 && <button className="text-link" onClick={() => setEvery(!every)}>{every ? 'Hide posts outside your topics' : `Show ${hidden} more outside your topics`}</button>}
        </div>
      </section>

      <AddPost add={(body) => send('POST', '/articles', body)} byHand={v.sources.filter((s) => !s.feedUrl)} />
      {v.past.length > 0 && <details><summary>Read and skipped ({v.past.length})</summary><div className="sheet rows"><ul className="list">{v.past.map((a) => (
        <Post key={a.id} {...row(a)} button={a.state === 'dismissed' ? <button className="start" aria-label={`Bring back ${a.title}`} onClick={() => void send('PATCH', `/articles/${a.id}`, { state: 'unread' })}>Bring back</button> : <span className="muted">Read</span>} />
      ))}</ul></div></details>}
    </>
  );
}

const Meta = ({ a, zone }: { a: Article; zone: string }) => <span className="meta small">{a.publisher}{a.publishedAt && `, ${shortDate(localDate(a.publishedAt, zone))}`}</span>;

function Post({ a, number, button, zone, open, toggle, children }: { a: Article; number?: number; button: ReactNode; zone: string; open: boolean; toggle: () => void; children?: ReactNode }) {
  const href = safeLink(a.url);
  return (
    <li>
      <div className="q-row">
        <button className="q-main" aria-expanded={open} onClick={toggle}>{number && <span className="num-col wide-only">{number}</span>}<span className="q-text"><span className="q-title"><span>{a.title}</span><Meta a={a} zone={zone} /></span></span></button>
        {button}
      </div>
      {open && <div className="drawer">{href && <a className="text-link" href={href} target="_blank" rel="noreferrer noopener">Open post</a>}{children}</div>}
    </li>
  );
}

function AddPost({ add, byHand }: { add: (body: { url: string; title: string }) => Promise<unknown>; byHand: { name: string; url: string; note: string }[] }) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const submit = async (e: FormEvent) => { e.preventDefault(); if (await add({ url: url.trim(), title })) { setUrl(''); setTitle(''); } };
  return (
    <details><summary>Add a post by its link</summary>
      <form className="sheet stack add-post" onSubmit={(e) => void submit(e)}>
        <p className="muted">For blogs without a feed: {byHand.map((s, n) => <span key={s.name}>{n > 0 && ', '}<a href={s.url} title={s.note} target="_blank" rel="noreferrer noopener">{s.name}</a></span>)}.</p>
        <Field label="Link"><input name="url" type="url" required placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        <Field label="Title"><input name="title" required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="row"><button className="primary">Read this next</button></div>
      </form>
    </details>
  );
}
