import { useState } from 'react';
import { api, type ReadingView, type Settings } from './api.ts';
import { Field, formatWhen, TagInput, useApp } from './ui.tsx';

type Source = Settings['reading']['sources'][number];

/** Which blogs supply posts. A blog turns on once its feed passes a check. */
export function Sources({ v, changed }: { v: ReadingView; changed: (v: ReadingView) => Promise<void> }) {
  const app = useApp();
  const zone = app.state.focus.zone;
  const [open, setOpen] = useState<string | null>(null);
  const [checking, setChecking] = useState('');
  const save = (patch: Partial<Settings['reading']>) => app.attempt(async () => {
    await api('PATCH', '/settings', { reading: { topics: v.topics, sources: v.sources, ...patch } });
    await changed(await api<ReadingView>('GET', '/reading'));
  });
  const change = (name: string, patch: Partial<Source>) => void save({ sources: v.sources.map((s) => (s.name === name ? { ...s, ...patch } : s)) });
  const check = (body: object, name: string) => {
    setChecking(name);
    void app.attempt(async () => {
      const r = await api('POST', '/reading/refresh', body);
      await changed(r);
      const failed = r.results.filter((x: any) => !x.ok);
      app.toast({ text: failed.length ? `Could not use ${failed.map((x: any) => `${x.name} (${x.error})`).join(', ')}.` : name ? `${name} is on.` : 'Every feed works.' });
    }).finally(() => setChecking(''));
  };
  const note = (s: Source) => [!s.feedUrl ? 'No feed' : s.verifiedAt ? `Checked ${formatWhen(s.verifiedAt, zone)}` : 'Not checked yet', s.topicsOnly && 'only your topics', s.note].filter(Boolean).join('. ').replace('. only', ', only');
  return (
    <>
      <section className="sheet rows" aria-labelledby="src-topics"><h2 id="src-topics">Your topics</h2>
        <p className="small muted">A blog set to “Only my topics” suggests a post only if it matches one of these.</p>
        <div className="set-edit"><Field label="Separate them with commas"><TagInput value={v.topics} onChange={(topics) => void save({ topics })} /></Field></div></section>
      <section className="sheet rows" aria-labelledby="src-blogs">
        <div className="group-head"><h2 id="src-blogs">Blogs</h2><button className="text-link" disabled={!!checking} onClick={() => check({ verifyAll: true }, '')}>{checking ? 'Checking…' : 'Check and turn on all'}</button></div>
        <ul className="list">{[...v.sources].sort((a, b) => Number(!!b.feedUrl) - Number(!!a.feedUrl)).map((s) => (
          <li key={s.name}>
            <div className="set-row"><span className="grow">{s.name}<span className="small muted">{note(s)}</span></span>
              <button className="text-link muted" aria-expanded={open === s.name} aria-label={`Edit ${s.name}`} onClick={() => setOpen(open === s.name ? null : s.name)}>Edit</button>
              {s.feedUrl && <input type="checkbox" role="switch" className="switch" aria-label={s.name} disabled={!!checking} checked={s.enabled} onChange={(e) => (e.target.checked && !s.verifiedAt ? check({ verify: s.name }, s.name) : change(s.name, { enabled: e.target.checked }))} />}</div>
            {open === s.name && <div className="set-edit">
              <Field label="Feed address"><input defaultValue={s.feedUrl ?? ''} placeholder="https://" onBlur={(e) => { const url = e.target.value.trim() || null; if (url !== s.feedUrl) change(s.name, { feedUrl: url, verifiedAt: null, enabled: false }); }} /></Field>
              {s.feedUrl && <label className="check"><input type="checkbox" checked={!!s.topicsOnly} onChange={(e) => change(s.name, { topicsOnly: e.target.checked })} /> Only my topics</label>}
              <div className="row"><a className="text-link" href={s.url} target="_blank" rel="noreferrer noopener">Open site</a>{s.feedUrl && <button className="text-link" disabled={!!checking} onClick={() => check({ verify: s.name }, s.name)}>Check feed</button>}</div>
            </div>}
          </li>
        ))}</ul>
      </section>
    </>
  );
}
