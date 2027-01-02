import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, newId, type Article, type ReadingView } from './api.ts';
import { AreaLink, CategoryTools } from './CategorySettings.tsx';
import { Sources } from './Sources.tsx';
import { moveTopics, OUTSIDE } from './move.ts';
import { Empty, Field, safeLink, shortDate, useApp } from './ui.tsx';
import { localDate } from '../../server/time.ts';

/** The category of blog posts: today's, the queued ones, the ones chosen to come next, then the newest. `from` shows one blog. */
export function Blogs({ id, title, from, all: home, changed }: { id: number; title: string; from: string | null; all: string; changed: () => Promise<void> }) {
  const app = useApp();
  const { focus } = app.state;
  const [v, setV] = useState<ReadingView | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [shown, setShown] = useState(20);
  const [every, setEvery] = useState(false);
  const [checking, setChecking] = useState(false);
  const [managing, setManaging] = useState(false);
  const load = useCallback(async () => { const r = await app.attempt(() => api<ReadingView>('GET', '/reading')); if (r) setV(r); /* eslint-disable-next-line */ }, []);
  useEffect(() => { void load(); }, [load, focus.revision]);
  if (!v) return <Empty>Loading…</Empty>;

  const send = (method: 'POST' | 'PATCH', path: string, body: object) => app.attempt(async () => {
    const r = await api<ReadingView & { result?: any }>(method, path, body);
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
  const queue = async (a: Article) => {
    const r = await send('POST', `/articles/${a.id}/queue`, { commandId: newId() });
    if (r) app.toast({ text: `Added “${a.title}” to your queue.${r.result.outsidePlan ? OUTSIDE : ''}`, undo: () => void unqueue(r.result.taskId, a) });
  };
  const unqueue = async (taskId: number, a: Article) => { if (await moveTopics(app, [taskId], 'category', a.title)) await load(); };
  const skip = async (a: Article) => { if (await send('PATCH', `/articles/${a.id}`, { state: 'dismissed' })) app.toast({ text: `Skipped “${a.title}”.`, undo: () => void send('PATCH', `/articles/${a.id}`, { state: 'unread' }) }); };
  const check = (body: object) => {
    setChecking(true);
    void app.attempt(async () => {
      const r = await api('POST', '/reading/refresh', body);
      setV(r);
      await Promise.all([app.refresh(), changed()]);
      const failed = r.results.filter((x: any) => !x.ok).map((x: any) => x.name);
      const added = r.results.reduce((n: number, x: any) => n + x.added, 0);
      app.toast({ text: `${added} new post${added === 1 ? '' : 's'}.${failed.length ? ` Could not reach ${failed.join(', ')}.` : ''}` });
    }).finally(() => setChecking(false));
  };

  const on = v.sources.filter((s) => s.enabled);
  const mine = (a: Article) => !from || a.publisher === from;
  const queued = v.queued.filter(mine);
  const all = (every ? [...v.latest, ...v.offTopic].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)) : v.latest).filter(mine);
  const hidden = v.offTopic.filter(mine).length;
  const row = (a: Article) => ({ a, zone: focus.zone, open: open === a.id, toggle: () => setOpen(open === a.id ? null : a.id) });
  const add = (a: Article) => <button className="queue-it" aria-label={`Queue: ${a.title}`} title="Add it to your queue" onClick={() => void queue(a)}><Mark on={false} />Queue</button>;
  const actions = (a: Article) => <><button className="text-link" onClick={() => void today(a)}>Read today</button><button className="text-link danger last" onClick={() => void skip(a)}>Skip this post</button></>;
  const t = v.today;
  const now = t?.article;

  return (
    <>
      <div className="head"><div>{from ? <a className="crumb" href={home}>{title}</a> : <AreaLink id={id} />}<h2 className="shelf-title">{from ?? title}</h2><p className="muted">{managing ? 'Choose which blogs supply posts.' : 'One post a day joins your queue, newest first.'}</p></div>
        <div className="shelf-tools">{managing ? <button className="soft" onClick={() => setManaging(false)}>Done</button> : <>{!from && <CategoryTools id={id} />}{!from && <button className="text-link" onClick={() => setManaging(true)}>Manage blogs</button>}<button className="text-link" disabled={checking || !on.length} onClick={() => check({ force: true })}>{checking ? 'Fetching…' : 'Get new posts'}</button></>}</div></div>
      {managing ? <Sources v={v} changed={async (x) => { setV(x); await changed(); }} /> : <>

      {on.length === 0 && <section className="panel"><h2>Turn on your blogs</h2><p>This checks {v.sources.filter((s) => s.feedUrl).length} engineering blogs and turns on each one that answers.</p><button className="primary" disabled={checking} onClick={() => check({ verifyAll: true })}>{checking ? 'Checking…' : 'Turn on all blogs'}</button></section>}

      {!from && <section className="sheet rows" aria-labelledby="blog-today"><h2 id="blog-today">Today</h2>
        {!t ? <div className="q-row"><p className="q-text muted">The daily reading target is off.</p><button className="start" onClick={() => void app.attempt(async () => { await api('PATCH', '/daily-plan/reading', { enabled: true }); await load(); await app.refresh(); })}>Turn on</button></div>
          : !now ? <p className="muted">{t.status === 'deferred' ? t.reason : 'No post is waiting. Turn on a blog, or add a post below.'}</p>
          : <div className="q-row"><span className="q-text"><span className="q-title"><span>{safeLink(now.url) ? <a href={safeLink(now.url)!} target="_blank" rel="noreferrer noopener">{now.title}</a> : now.title}</span><Meta a={now} zone={focus.zone} /></span>{t.status === 'deferred' && <span className="why small muted">{t.reason}</span>}</span>
            {t.status === 'done' ? <span className="badge s-done">Done</span> : focus.current?.id === t.taskId ? <a className="button start on" href="#/">Open</a>
              : t.status === 'planned' && <button className="start" aria-label={`Start reading ${now.title}`} onClick={() => void app.act('choose', {}, t.taskId!).then((r) => { if (r) location.hash = '#/'; })}>Start</button>}</div>}
      </section>}

      {queued.length > 0 && <section className="sheet rows" aria-labelledby="blog-queued"><h2 id="blog-queued">In your queue</h2>
        <ul className="list">{queued.map((a) => (
          <Post key={a.id} {...row(a)} button={focus.current?.id === a.taskId ? <a className="button queue-it on" href="#/">On now</a> : <button className="queue-it on" aria-label={`Queued: ${a.title}`} title={`Put it back in ${title}`} onClick={() => void unqueue(a.taskId, a)}><Mark on />Queued</button>} />
        ))}</ul></section>}

      {!from && v.next.length > 0 && <section className="sheet rows" aria-labelledby="blog-next"><h2 id="blog-next">Up next</h2>
        <ul className="list">{v.next.map((a, n) => (
          <Post key={a.id} {...row(a)} number={n + 1} button={<span className="inline"><button className="quiet" aria-label={`Move up: ${a.title}`} disabled={n === 0} onClick={() => void order(a, 'up')}>↑</button><button className="quiet" aria-label={`Move down: ${a.title}`} disabled={n === v.next.length - 1} onClick={() => void order(a, 'down')}>↓</button>{add(a)}</span>}>
            <button className="text-link" onClick={() => void order(a, 'remove')}>Take out of Up next</button>{actions(a)}
          </Post>
        ))}</ul></section>}

      <section className="sheet rows" aria-labelledby="blog-new">
        <h2 id="blog-new">Newest</h2>

        {all.length === 0 ? <Empty>{hidden ? 'No post here matches your topics.' : 'No posts are waiting.'}</Empty>
          : <ul className="list">{all.slice(0, shown).map((a) => <Post key={a.id} {...row(a)} button={add(a)}><button className="text-link" onClick={() => void next(a)}>Read next</button>{actions(a)}</Post>)}</ul>}
        <div className="row">
          {all.length > shown && <button className="text-link" onClick={() => setShown(shown + 20)}>Show more</button>}
          {hidden > 0 && <button className="text-link" onClick={() => setEvery(!every)}>{every ? 'Hide posts outside your topics' : `Show ${hidden} more outside your topics`}</button>}
        </div>
      </section>

      {!from && <AddPost add={(body) => send('POST', '/articles', body)} byHand={v.sources.filter((s) => !s.feedUrl)} />}
      {v.past.length > 0 && <details><summary>Read and skipped ({v.past.length})</summary><div className="sheet rows"><ul className="list">{v.past.map((a) => (
        <Post key={a.id} {...row(a)} button={a.state === 'dismissed' ? <button className="start" aria-label={`Bring back ${a.title}`} onClick={() => void send('PATCH', `/articles/${a.id}`, { state: 'unread' })}>Bring back</button> : <span className="muted">Read</span>} />
      ))}</ul></div></details>}
      </>}
    </>
  );
}

const Mark = ({ on }: { on: boolean }) => <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={on ? 'M2.5 7.5l3 3 6-7' : 'M7 2v10M2 7h10'} /></svg>;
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
