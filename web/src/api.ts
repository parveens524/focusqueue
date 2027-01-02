import type { viewFocus, viewQueue, Action, ActionOptions } from '../../server/focus.ts';
import type { viewDay } from '../../server/history.ts';
import type { listReviews } from '../../server/reviews.ts';
import type { viewPlan } from '../../server/plans.ts';
import type { viewDaily, viewReading } from '../../server/daily.ts';
import type { listRoutines } from '../../server/routines.ts';
import type { viewDayPlan } from '../../server/dayplan.ts';
import type { viewShelves } from '../../server/shelves.ts';
import type { Category } from '../../server/tasks.ts';

export type { Action, ActionOptions, Category };
export type { CaptureResult, AppCommand } from '../../server/capture.ts';
export type { Draft, Item, Card, Receipt } from '../../server/plans.ts';
export type { Follow, Priority, Settings } from '../../server/context.ts';
export type { Interview } from '../../server/interviews.ts';
export type { Crunch } from '../../server/daily.ts';
export type { HistoryItem } from '../../server/history.ts';
export type FocusView = ReturnType<typeof viewFocus>;
export type QueueView = ReturnType<typeof viewQueue>;
export type DayPlanView = ReturnType<typeof viewDayPlan>;
export type Shelf = ReturnType<typeof viewShelves>[number];
export type { Topic } from '../../server/shelves.ts';
export type DayView = ReturnType<typeof viewDay>;
export type Review = ReturnType<typeof listReviews>[number];
export type PlanView = ReturnType<typeof viewPlan> & { direct?: boolean };
export type DailyView = ReturnType<typeof viewDaily>;
export type Routine = ReturnType<typeof listRoutines>[number];
export type { Article } from '../../server/reading.ts';
export type ReadingView = ReturnType<typeof viewReading>;
export interface State { focus: FocusView; today: DayView['totals'] }
export interface AreaRow { id: number; name: string; priority: import('../../server/context.ts').Priority | null; paused: boolean; archived: boolean; follow: import('../../server/context.ts').Follow | null }
export interface Catalog { areas: AreaRow[]; categories: (Category & { starterSteps: string[]; blogs: boolean })[]; suggested: { name: string; categories: string[] }[]; goals: { id: number; title: string }[] }

export class ApiError extends Error {
  code: string;
  details: any;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const newId = () => crypto.randomUUID();

/** One automatic retry on a dropped connection. Command IDs make that safe for writes. */
export async function api<T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const send = () => fetch(`/api${path}`, {
    method, signal,
    headers: { 'x-focusqueue': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let res: Response;
  try {
    res = await send().catch((e) => { if (signal?.aborted || path.includes('/generate')) throw e; return send(); });
  } catch {
    throw signal?.aborted ? new ApiError('canceled', 'Canceled. Your text is saved.') : new ApiError('unreachable', 'FocusQueue is not running. Start it with “npm start”.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? 'unknown', data.message ?? 'Something went wrong', data.details);
  return data as T;
}
