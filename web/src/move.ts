import { api, newId, type State } from './api.ts';
import type { AppContext } from './ui.tsx';

/** The last screen outside the editor, which is where Save and Cancel return to. */
export const places = { last: '' };
export const goBack = () => { location.hash = `#/${places.last}`; };

type Place = 'queue' | 'category';
interface Moved { taskIds: number[]; topics: number; needed: string[] }

/** Moves topics between their category and the queue, with Undo. */
export async function moveTopics(app: AppContext, taskIds: number[], to: Place, name?: string): Promise<boolean> {
  const send = (ids: number[], place: Place) => app.attempt(async () => {
    const r = await api<Moved & State>('POST', '/tasks/move', { taskIds: ids, to: place, commandId: newId() });
    app.setState({ focus: r.focus, today: r.today });
    return { ...r, outside: !!r.focus.scope.day };
  });
  const r = await send(taskIds, to);
  if (!r) return false;
  const what = name && r.topics === 1 ? `“${name}”` : `${r.topics} topic${r.topics === 1 ? '' : 's'}`;
  app.toast({
    text: `${to === 'queue' ? `Added ${what} to your queue` : `Put ${what} back`}.${r.needed.length ? ` ${r.needed.join(', ')} came too, because it has to be done first.` : ''}${to === 'queue' && r.outside ? OUTSIDE : ''}`,
    undo: () => void send(r.taskIds, to === 'queue' ? 'category' : 'queue'),
  });
  return true;
}

export const OUTSIDE = ' It waits outside today’s plan.';

/** Adds one task to today's plan. */
export async function addToday(app: AppContext, id: number, title: string): Promise<void> {
  await app.attempt(async () => {
    const r = await api<State>('POST', '/day-plan/add', { taskIds: [id], commandId: newId() });
    app.setState({ focus: r.focus, today: r.today });
    app.toast({ text: `Added “${title}” to today’s plan.` });
  });
}
