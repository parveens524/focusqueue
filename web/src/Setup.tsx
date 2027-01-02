import { useState } from 'react';
import { api, type State } from './api.ts';
import { Field, useApp } from './ui.tsx';

export const ZONES = Intl.supportedValuesOf('timeZone').concat('UTC').filter((z, i, a) => a.indexOf(z) === i);
export const ZoneInput = ({ value, onChange, label }: { value: string; onChange: (z: string) => void; label?: string }) => <>
  <input list="zones" aria-label={label} required value={value} onChange={(e) => onChange(e.target.value)} />
  <datalist id="zones">{ZONES.map((z) => <option key={z} value={z} />)}</datalist>
</>;

export function Setup() {
  const app = useApp();
  const [areas, setAreas] = useState(() => app.catalog.suggested.map((a) => ({ name: a.name, on: true, text: a.categories.join(', ') })));
  const [zone, setZone] = useState(app.state.focus.zone);
  const [first, setFirst] = useState('');
  const change = (n: number, patch: object) => setAreas(areas.map((a, i) => (i === n ? { ...a, ...patch } : a)));
  const save = () => app.attempt(async () => {
    const chosen = areas.filter((a) => a.on && a.name.trim()).map((a) => ({ name: a.name.trim(), categories: a.text.split(',').map((s) => s.trim()).filter(Boolean) }));
    const s = await api<State>('POST', '/setup', { areas: chosen, zone });
    await app.reloadCatalog();
    if (first.trim()) {
      const r = await api('POST', '/captures', { text: first, requestId: crypto.randomUUID(), as: 'task' });
      app.setState({ focus: r.focus, today: r.today });
    } else app.setState(s);
  });
  return (
    <main className="page setup">
      <h1>Set up FocusQueue</h1>
      <p className="lead">Pick the parts of your life you want tasks for. You can change all of this later.</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <ul className="list sheet">{areas.map((a, n) => (
          <li key={n} className="item">
            <input type="checkbox" checked={a.on} onChange={(e) => change(n, { on: e.target.checked })} aria-label={`Use ${a.name}`} />
            <div className="grow stack tight">
              <input aria-label="Area name" value={a.name} disabled={!a.on} onChange={(e) => change(n, { name: e.target.value })} />
              <input aria-label={`Categories in ${a.name}, separated by commas`} value={a.text} disabled={!a.on} onChange={(e) => change(n, { text: e.target.value })} />
            </div>
          </li>
        ))}</ul>
        <button type="button" className="link" onClick={() => setAreas([...areas, { name: '', on: true, text: '' }])}>Add another area</button>
        <Field label="Time zone"><ZoneInput value={zone} onChange={setZone} /></Field>
        <Field label="First task (optional)"><input value={first} onChange={(e) => setFirst(e.target.value)} placeholder="Something you can finish in half an hour" /></Field>
        <div className="row"><button className="primary big">Start</button></div>
      </form>
    </main>
  );
}
