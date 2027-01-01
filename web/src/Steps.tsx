import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { byPhase, fillSteps, PHASES, stepLines, suggestSteps, toList, type Phase } from '../../server/steps.ts';
import { Linked } from './ui.tsx';

interface Row { id: number; phase: Phase; text: string }
let made = 0;
const toRows = (steps: string[]): Row[] => { const s = byPhase(steps); return PHASES.flatMap((phase) => s[phase].map((text) => ({ id: ++made, phase, text }))); };
const inOrder = (rows: Row[]) => PHASES.flatMap((p) => rows.filter((r) => r.phase === p));
const NONE: Record<Phase, string> = { Start: '', Do: '', Finish: '' };
const ADD: Record<Phase, string> = { Start: 'Add a step to get going', Do: 'Add a step for the work', Finish: 'Add a step to wrap up' };

const Icon = ({ d }: { d: string }) => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={d} /></svg>;

/** Steps in their three phases: type, press Enter for the next one, paste a list, or drag to reorder. */
export function StepEditor({ initial, about, offer, onChange }: { initial: string[]; about: { category: string; title: string }; offer?: boolean; onChange: (steps: string[]) => void }) {
  const [rows, setRows] = useState(() => toRows(initial));
  const [adds, setAdds] = useState(NONE);
  const [selected, select] = useState<number | null>(null);
  const [suggesting, setSuggesting] = useState(!!offer && !initial.length);
  const focusNext = useRef<number | null>(null);
  const dragged = useRef<number | null>(null);
  useEffect(() => {
    if (focusNext.current === null) return;
    document.getElementById(`step-${focusNext.current}`)?.focus();
    focusNext.current = null;
  });

  // Text still waiting in an "add" line counts, so Save never drops it.
  const commit = (next: Row[], waiting = adds) => {
    const ordered = inOrder(next);
    setRows(ordered);
    setAdds(waiting);
    onChange(toList(Object.fromEntries(PHASES.map((p) => [p, [...ordered.filter((r) => r.phase === p).map((r) => r.text.trim()), waiting[p].trim()].filter(Boolean)])) as Record<Phase, string[]>));
  };
  const insert = (phase: Phase, texts: string[], before: number | null, waiting = adds) => {
    const fresh = texts.map((text) => ({ id: ++made, phase, text }));
    const at = before === null ? -1 : rows.findIndex((r) => r.id === before);
    commit(at < 0 ? [...rows, ...fresh] : [...rows.slice(0, at), ...fresh, ...rows.slice(at)], waiting);
    return fresh.at(-1)?.id ?? null;
  };
  const after = (id: number) => { const i = rows.findIndex((r) => r.id === id); return rows[i + 1]?.phase === rows[i]!.phase ? rows[i + 1]!.id : null; };
  const move = (id: number, phase: Phase, before: number | null) => {
    const row = rows.find((r) => r.id === id);
    if (!row || id === before) return;
    const rest = rows.filter((r) => r.id !== id);
    const at = before === null ? rest.length : rest.findIndex((r) => r.id === before);
    commit([...rest.slice(0, at), { ...row, phase }, ...rest.slice(at)]);
    focusNext.current = id;
  };
  const nudge = (r: Row, by: 1 | -1) => {
    const i = rows.indexOf(r);
    const beside = rows[i + by];
    if (beside?.phase === r.phase) return move(r.id, r.phase, by < 0 ? beside.id : after(beside.id));
    const phase = PHASES[PHASES.indexOf(r.phase) + by];
    if (phase) move(r.id, phase, by < 0 ? null : rows.find((x) => x.phase === phase)?.id ?? null);
  };
  const remove = (r: Row) => {
    const i = rows.indexOf(r);
    const near = rows[i - 1] ?? rows[i + 1];
    commit(rows.filter((x) => x !== r));
    focusNext.current = near?.id ?? null;
  };
  const pasted = (e: React.ClipboardEvent, use: (lines: string[]) => void) => {
    const text = e.clipboardData.getData('text');
    if (!/\n/.test(text.trim())) return;
    e.preventDefault();
    use(stepLines(text));
  };
  const drop = (phase: Phase, before: number | null) => ({
    onDragOver: (e: DragEvent) => { if (dragged.current !== null) e.preventDefault(); },
    onDrop: (e: DragEvent) => { if (dragged.current === null) return; e.preventDefault(); move(dragged.current, phase, before); dragged.current = null; },
  });
  const use = (steps: string[]) => {
    const have = new Set(rows.map((r) => r.text));
    commit([...rows, ...toRows(steps).filter((r) => !have.has(r.text))]);
    setSuggesting(false);
  };

  return (
    <section className="sheet step-editor" aria-label="Steps">
      <div className="row between"><h2>Steps {rows.length > 0 && <span className="muted small">{rows.length}</span>}</h2>
        {!suggesting && <button type="button" className="text-link" onClick={() => setSuggesting(true)}>Suggest steps</button>}</div>
      {suggesting && <Suggestion key={about.category} {...about} use={use} close={() => setSuggesting(false)} />}
      {PHASES.map((p) => (
        <div key={p} className="step-group" role="group" aria-label={p}>
          <span className="step-phase" aria-hidden="true">{p}</span>
          <div>
            {rows.filter((r) => r.phase === p).map((r) => (
              <div key={r.id} className={`step-row ${selected === r.id ? 'on' : ''}`} onFocus={() => select(r.id)} {...drop(p, r.id)}>
                <span className="grip" aria-hidden="true" draggable onDragStart={(e) => { dragged.current = r.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.text); }} onDragEnd={() => { dragged.current = null; }}>
                  <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor">{[3, 8, 13].flatMap((y) => [2.5, 7.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />))}</svg></span>
                <input id={`step-${r.id}`} aria-label={`${p} step`} maxLength={390} value={r.text} onChange={(e) => commit(rows.map((x) => (x === r ? { ...x, text: e.target.value } : x)))}
                  onPaste={(e) => pasted(e, (lines) => { focusNext.current = insert(p, lines, after(r.id)); })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); focusNext.current = insert(p, [''], after(r.id)); }
                    else if (e.key === 'Backspace' && !r.text) { e.preventDefault(); remove(r); }
                  }} />
                {selected === r.id && <>
                  <button type="button" className="icon" aria-label="Move up" onClick={() => nudge(r, -1)}><Icon d="M8 13V3M4 7l4-4 4 4" /></button>
                  <button type="button" className="icon" aria-label="Move down" onClick={() => nudge(r, 1)}><Icon d="M8 3v10M4 9l4 4 4-4" /></button>
                  <button type="button" className="icon" aria-label="Remove step" onClick={() => remove(r)}><Icon d="M4 4l8 8M12 4l-8 8" /></button>
                </>}
              </div>
            ))}
            <div className="step-row" {...drop(p, null)}>
              <span className="grip add" aria-hidden="true"><Icon d="M8 3v10M3 8h10" /></span>
              <input aria-label={`Add a step to ${p}`} placeholder={ADD[p]} maxLength={390} value={adds[p]} onFocus={() => select(null)} onChange={(e) => commit(rows, { ...adds, [p]: e.target.value })}
                onPaste={(e) => pasted(e, (lines) => insert(p, lines, null))}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (adds[p].trim()) insert(p, [adds[p].trim()], null, { ...adds, [p]: '' }); } }} />
            </div>
          </div>
        </div>
      ))}
      <p className="small muted">Press Enter for the next step, or paste a whole list. Links open, and text inside `backticks` gets a copy button.</p>
    </section>
  );
}

const ANSWERS = 'focusqueue-step-answers';
const answersFor = (category: string): Record<string, string> => { try { return JSON.parse(localStorage.getItem(ANSWERS) ?? '{}')[category] ?? {}; } catch { return {}; } };

/** Offers small steps for this kind of task, and asks for the details they need. */
function Suggestion({ category, title, use, close }: { category: string; title: string; use: (steps: string[]) => void; close: () => void }): ReactNode {
  const { asks, steps } = suggestSteps(category, title);
  const [answers, setAnswers] = useState(() => answersFor(category));
  const filled = fillSteps(steps, answers);
  const accept = () => {
    try { localStorage.setItem(ANSWERS, JSON.stringify({ ...JSON.parse(localStorage.getItem(ANSWERS) ?? '{}'), [category]: answers })); } catch { /* Private windows can refuse storage. */ }
    use(filled);
  };
  return (
    <div className="suggestion" role="group" aria-label="Suggested steps">
      {asks.map((a) => <label key={a.name} className="field"><span>{a.label} <span className="muted">Leave it empty to skip that step.</span></span>
        <input value={answers[a.name] ?? ''} placeholder={a.example} onChange={(e) => setAnswers({ ...answers, [a.name]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); accept(); } }} /></label>)}
      <ol>{filled.map((s, n) => <li key={n}><Linked text={s.replace(/^(Start|Finish): /, '')} /></li>)}</ol>
      <div className="row"><button type="button" className="primary" onClick={accept}>Use these steps</button><button type="button" onClick={close}>Write my own</button></div>
    </div>
  );
}
