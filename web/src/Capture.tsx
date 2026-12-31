import { useEffect, useRef, useState } from 'react';
import { api, ApiError, newId, type AppCommand, type CaptureResult, type State } from './api.ts';
import { CategorySelect, DateTime, Dialog, Field, PrioritySelect, useApp } from './ui.tsx';
import { OUTSIDE } from './move.ts';
import { RoutineForm } from './Settings.tsx';

/** Plans the user just asked for by topic. Reloading a plan page must never bill a second request. */
export const planNow = new Set<number>();

type Pending = Exclude<CaptureResult, { kind: 'task' }>;

const EXAMPLES = ['Finish the design doc by noon tomorrow, urgent', 'Kafka, Redis, consistent hashing'];

export function Capture() {
  const app = useApp();
  const [text, setText] = useState('');
  const [pending, setPending] = useState<{ result: Pending; text: string; requestId: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [reads, setReads] = useState<{ kind: string; text: string } | null>(null);
  const [examples, setExamples] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // The same text keeps its request ID until it is stored, so a resend cannot duplicate it.
  const request = useRef(newId());
  const zone = app.state.focus.zone;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target as HTMLElement).closest('input, textarea, select, dialog')) { e.preventDefault(); input.current?.focus(); }
    };
    const close = () => setExamples(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('hashchange', close);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('hashchange', close); };
  }, []);

  useEffect(() => {
    if (!text.trim()) return setReads(null);
    let stale = false;
    const t = setTimeout(() => { api('POST', '/captures/preview', { text }).then((r) => { if (!stale) setReads(r); }).catch(() => {}); }, 200);
    return () => { stale = true; clearTimeout(t); };
  }, [text]);

  const send = async (body: { text: string; requestId: string; [k: string]: unknown }) => {
    setSending(true);
    const r = await app.attempt(() => api<CaptureResult & State>('POST', '/captures', body));
    setSending(false);
    if (!r) return;
    app.setState({ focus: r.focus, today: r.today });
    setText('');
    setExamples(false);
    request.current = newId();
    if (r.kind === 'task') {
      setPending(null);
      const id = r.task.id;
      app.toast({
        text: `${r.queuedNext ? 'Queued next' : 'Saved'}: ${r.task.title} · ${r.interpreted.join(' · ')}${r.outsidePlan ? `.${OUTSIDE}` : ''}`,
        undo: () => void app.attempt(async () => app.setState(await api<State>('POST', '/tasks/undo-add', { taskIds: [id] }))),
      });
    } else if (r.kind === 'planning') {
      setPending(null);
      if (r.topics) planNow.add(r.captureId);
      location.hash = `#/plans/${r.captureId}`;
    } else setPending({ result: r, text: body.text, requestId: body.requestId });
  };

  return (
    <>
      <form className="capture" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !sending) void send({ text, requestId: request.current }); }}>
        <textarea ref={input} rows={1} value={text} onChange={(e) => setText(e.target.value)} onFocus={() => setExamples(true)} aria-label="Add a task, a topic, a list of topics or a goal. Shift and Enter starts a new line." placeholder="Add a task, topic or goal" maxLength={8000}
          onKeyDown={(e) => { if (e.key === 'Escape') setExamples(false); if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form!.requestSubmit(); } }} />
        <button className={text.trim() ? 'primary' : 'soft'} disabled={sending}>{reads?.kind === 'planning' ? 'Plan it' : 'Add'}</button>
      </form>
      {reads && <p className="reads">{reads.text}</p>}
      {examples && !text && <p className="tries"><span>Try</span>{EXAMPLES.map((e) => <button key={e} type="button" onClick={() => { setText(e); input.current?.focus(); }}>{e}</button>)}</p>}
      {pending && <Resolve key={pending.requestId} {...pending} zone={zone} onClose={() => setPending(null)} send={send} />}
    </>
  );
}

function Resolve({ result, text, requestId, zone, onClose, send }: { result: Pending; text: string; requestId: string; zone: string; onClose: () => void; send: (b: any) => Promise<void> }) {
  const app = useApp();
  const proposal = result.kind === 'confirm' || result.kind === 'duplicate' ? result.proposal : null;
  const [fields, setFields] = useState(() => ({
    title: proposal?.title ?? text, categoryId: proposal?.categoryId ?? null, priority: proposal?.priority ?? null, estimate: proposal?.estimate ?? null,
    availableAt: proposal?.availableAt ?? null, dueAt: proposal?.dueAt ?? null,
  }));

  if (result.kind === 'command') {
    return (
      <Dialog title={`${result.command.label}?`} onClose={onClose}>
        <div className="row end">
          <button onClick={() => void send({ text, requestId, as: 'task' })}>Save as a task instead</button>
          <button className="primary" onClick={() => { onClose(); void runCommand(app, result.command); }}>Apply</button>
        </div>
      </Dialog>
    );
  }
  if (result.kind === 'routine') {
    return (
      <Dialog title="Set up this routine" onClose={onClose}>
        {result.proposal.questions.length > 0 && <p className="note">{result.proposal.questions.join(' ')}</p>}
        <RoutineForm initial={{ ...result.proposal, startTime: result.proposal.startTime ?? '' }} onDone={onClose} />
        <button className="link" onClick={() => void send({ text, requestId, as: 'task' })}>Save as a single task instead</button>
      </Dialog>
    );
  }
  if (result.kind === 'duplicate') {
    return (
      <Dialog title="You already have this task" onClose={onClose}>
        <p>“{result.existing.title}” is {result.existing.shelved ? 'kept' : 'open'} in {result.existing.area} / {result.existing.category}{result.existing.shelved && ', and it is not in your queue'}.</p>
        <div className="row end">
          <button onClick={onClose}>Keep existing</button>
          <button onClick={() => void send({ text, requestId, fields, duplicate: 'update' })}>{result.existing.shelved ? 'Add that one to the queue' : 'Update it'}</button>
          <button className="primary" onClick={() => void send({ text, requestId, fields, duplicate: 'add' })}>Add separately</button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Check the details" onClose={onClose}>
      {result.kind === 'confirm' && <ul className="note">{result.questions.map((q) => <li key={q}>{q}</li>)}</ul>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void send({ text, requestId, fields }); }}>
        <Field label="Task"><input required value={fields.title} onChange={(e) => setFields({ ...fields, title: e.target.value })} /></Field>
        <div className="grid">
          <Field label="Category"><CategorySelect value={fields.categoryId} empty="Inbox" onChange={(categoryId) => setFields({ ...fields, categoryId })} /></Field>
          <Field label="Priority"><PrioritySelect value={fields.priority} onChange={(priority) => setFields({ ...fields, priority })} /></Field>
          <Field label="Available from"><DateTime zone={zone} value={fields.availableAt} onChange={(availableAt) => setFields({ ...fields, availableAt })} /></Field>
          <Field label="Deadline"><DateTime zone={zone} value={fields.dueAt} onChange={(dueAt) => setFields({ ...fields, dueAt })} /></Field>
          <Field label="Minutes"><input type="number" min={1} max={1440} value={fields.estimate ?? ''} onChange={(e) => setFields({ ...fields, estimate: Number(e.target.value) || null })} /></Field>
        </div>
        <div className="row end"><button type="button" onClick={onClose}>Not now</button><button className="primary">Save task</button></div>
      </form>
    </Dialog>
  );
}

export async function runCommand(app: ReturnType<typeof useApp>, c: AppCommand): Promise<void> {
  if (c.type === 'scope') {
    const { name: _n, maxMinutes: _m, showUnestimated: _s, ...before } = app.state.focus.scope;
    const r = await app.act('scope', { scope: c.scope });
    if (r) app.toast({ text: c.label, undo: () => void app.act('scope', { scope: before }) });
    return;
  }
  if (c.type === 'selection') return startSelection(app, c.taskIds, c.startId ?? undefined);
  await app.attempt(async () => {
    const r = await api<{ undo: AppCommand } & State>('POST', '/commands', c);
    app.setState({ focus: r.focus, today: r.today });
    void app.reloadCatalog();
    app.toast({ text: c.label, undo: () => void app.attempt(async () => { app.setState(await api<State>('POST', '/commands', r.undo)); await app.reloadCatalog(); }) });
  });
}

export async function startSelection(app: ReturnType<typeof useApp>, taskIds: number[], startId?: number, current?: 'keep' | 'switch'): Promise<void> {
  try {
    const r = await api<State>('POST', '/focus/selection', { taskIds, startId, current, revision: app.state.focus.revision, commandId: newId() });
    app.setState({ focus: r.focus, today: r.today });
    location.hash = '#/';
  } catch (e) {
    if (e instanceof ApiError && e.code === 'confirm_scope') {
      app.confirm({ title: e.message, options: [
        { label: 'Finish it first', run: () => void startSelection(app, taskIds, startId, 'keep') },
        { label: 'Switch now', run: () => void startSelection(app, taskIds, startId, 'switch') },
      ] });
    } else await app.attempt(() => Promise.reject(e));
  }
}
