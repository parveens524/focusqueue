/** HTTP surface. Loopback only; every body is validated before it reaches the core. */
import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import { claudePlanner, planPayload, planWithClaude, suggestRecall, type Planner } from './ai.ts';
import { dailyBackup, listBackups, manualBackup, restoreByName } from './backup.ts';
import { applyCommand, capture, preview } from './capture.ts';
import { AppError, Ctx, PRIORITIES, type Settings } from './context.ts';
import { viewDayPlan } from './dayplan.ts';
import { blogsCategory, crunchPlan, defineTarget, ensureBlogs, queueArticle, readToday, reconcileDaily, viewDaily, viewReading } from './daily.ts';
import { act, addToDay, focusSelection, heartbeat, moveTasks, reconcile, skipDay, startDay, undoAdd, viewFocus, viewQueue } from './focus.ts';
import { range, toCsv, toMarkdown, viewDay } from './history.ts';
import { listInterviews, saveInterview } from './interviews.ts';
import { acceptPlan, addTopicCategories, autoKeys, catalogPlan, discardPlan, extendGoal, getCapture, listPlans, saveDraft, viewPlan } from './plans.ts';
import { addArticle, checkSource, orderArticle, refresh, setArticleState, type Fetcher } from './reading.ts';
import { listReviews, patchFollow, recordAttempt } from './reviews.ts';
import { listRoutines, previewDates, saveRoutine } from './routines.ts';
import { readFocus } from './selection.ts';
import { addTopics, fileTopics, viewShelves } from './shelves.ts';
import { briefHints } from './parse.ts';
import { parseTopics } from './topics.ts';
import { categories, createCategory, ensureInbox, getTask, patchArea, patchCategory, patchTask, seedAreas, starterSteps, SUGGESTED_AREAS, viewTask } from './tasks.ts';
import { isDate, isTime, isValidZone, MINUTE } from './time.ts';

const id = z.coerce.number().int().positive();
const instant = z.number().int().positive();
const priority = z.enum(PRIORITIES as [string, ...string[]]) as z.ZodType<(typeof PRIORITIES)[number]>;
const str = (max = 500) => z.string().max(max);
const date = z.string().refine(isDate, 'Use a date like 2026-12-29');
const time = z.string().refine(isTime, 'Use a time like 07:00');
const minutes = z.number().int().positive().max(1440);
const command = z.string().min(8).max(100);
const follow = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('none') }),
  z.object({ mode: z.literal('one'), days: z.number().int().min(1).max(730) }),
  z.object({ mode: z.literal('series'), gaps: z.array(z.number().int().min(1).max(730)).min(1).max(12) }),
]);
const scope = z.object({ areaId: id.optional(), categoryId: id.optional(), goalId: id.optional(), day: z.boolean().optional() });
const steps = z.array(str(400).trim().min(1)).max(30);
const currentChoice = z.enum(['keep', 'switch']).optional();
const openTasks = z.union([id, z.literal('pause')]).optional();

const Body = {
  capture: z.object({
    text: str(8000).min(1), requestId: command, as: z.enum(['auto', 'task', 'planning']).optional(), duplicate: z.enum(['update', 'add']).optional(),
    fields: z.object({
      title: str(300).min(1), categoryId: id.nullable(), priority: priority.nullable(), estimate: minutes.nullable(),
      availableAt: instant.nullable(), dueAt: instant.nullable(), doneWhen: str(), notes: str(8000),
    }).partial().optional(),
  }),
  action: z.object({
    action: z.enum(['start', 'pause', 'done', 'later', 'skip', 'blocked', 'cancel', 'choose', 'pin', 'unpin', 'end_day', 'resume', 'scope',
      'clear_selection', 'reopen', 'unblock', 'resolve_gap', 'dismiss_notice']),
    taskId: id.optional(), revision: z.number().int(), commandId: command,
    options: z.object({
      notes: str(20000), artifact: str(2000), follow, prompt: str(600), outcome: z.enum(['recalled', 'helped', 'failed', 'waiting']), date, until: instant,
      preset: z.enum(['15m', '1h', 'tomorrow']), reason: str(), prerequisiteId: id, confirm: z.boolean(), scope, maxMinutes: minutes.nullable(),
      showUnestimated: z.boolean(), current: currentChoice, count: z.boolean(), keepLater: z.boolean(),
    }).partial().optional(),
  }),
  selection: z.object({ taskIds: z.array(id).min(1).max(500), startId: id.optional(), current: currentChoice, revision: z.number().int(), commandId: command }),
  task: z.object({
    revision: z.number().int(), title: str(300).optional(), checklist: steps.optional(), description: str(8000).optional(), doneWhen: str().optional(), categoryId: id.optional(),
    priority: priority.nullable().optional(), estimate: minutes.nullable().optional(), availableAt: instant.nullable().optional(), dueAt: instant.nullable().optional(),
    blockReason: str().nullable().optional(), notes: str(20000).optional(), artifact: str(2000).optional(), position: z.number().int().optional(),
    prerequisites: z.array(id).max(50).optional(), tags: z.array(str(60)).max(20).optional(),
  }),
  category: z.object({ name: str(80), areaId: id.optional(), area: str(80).optional() }),
  categoryPatch: z.object({
    name: str(80), areaId: id, priority: priority.nullable(), paused: z.boolean(), archived: z.boolean(), follow: follow.nullable(), openTasks,
    override: z.object({ priority, expiresAt: instant }).nullable(), starterSteps: steps, subcategories: z.array(str(80).trim().min(1)).max(40),
  }).partial(),
  interview: z.object({
    company: str(120), role: str(120), round: str(120), startAt: instant.nullable(), zone: str(80), status: z.enum(['tentative', 'confirmed', 'canceled', 'done']),
    competencies: z.array(str(80)).max(30), exclusions: z.array(str(80)).max(30), weakTopics: z.array(str(80)).max(30), goalIds: z.array(id).max(30),
    prepMinutes: minutes.nullable(), jobDescription: str(20000),
  }).partial(),
  routine: z.object({
    title: str(300), categoryId: id, days: z.array(z.number().int().min(0).max(6)).min(1).max(7), startTime: time, duration: minutes.nullable().optional(),
    deadlineTime: time.nullable().optional(), startDate: date.optional(), endDate: date.nullable().optional(), missedPolicy: z.enum(['expire', 'carry']).optional(), steps: steps.optional(), active: z.boolean().optional(),
  }),
  accept: z.object({
    keys: z.array(str(80)).max(40), mode: z.enum(['queue', 'start', 'category']).optional(), commandId: command,
    resolutions: z.record(z.string(), z.enum(['add', 'update'])).optional(), current: currentChoice,
  }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('override'), categoryId: id, priority: priority.nullable(), expiresAt: instant.nullable(), label: str() }),
    z.object({ type: z.literal('priority'), taskId: id, priority: priority.nullable(), label: str() }),
  ]),
  settings: z.object({
    zone: z.string().refine(isValidZone, 'Unknown time zone'), morningTime: time, autoSelect: z.boolean(), cardCap: z.number().int().min(5).max(60), level: str(80).min(1),
    interviewBuffer: z.number().int().min(0).max(240), follow, setupDone: z.boolean(),
    ai: z.object({ enabled: z.boolean(), model: z.string().regex(/^claude-[a-z0-9-]+$/), redact: z.array(str(100)).max(50), retainInput: z.boolean() }),
    backup: z.object({ daily: z.boolean(), keep: z.number().int().min(1).max(90) }),
    reading: z.object({
      topics: z.array(str(60)).max(30),
      sources: z.array(z.object({ name: str(80).min(1), url: str(500), feedUrl: str(500).nullable(), enabled: z.boolean(), verifiedAt: z.number().nullable(), note: str(), topicsOnly: z.boolean().optional() })).max(50),
    }),
  }).partial(),
  target: z.object({ definition: str(200).nullable(), categoryId: id.nullable(), minutes, enabled: z.boolean(), label: str(60).min(1), catalogApproved: z.boolean(), steps }).partial(),
};

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value ?? {});
  if (r.success) return r.data;
  const first = r.error.issues[0]!;
  throw new AppError(422, 'invalid_request', `${first.path.join('.') || 'request'}: ${first.message}`);
}
const param = (req: FastifyRequest) => parse(id, (req.params as { id: string }).id);

export interface AppOptions { webDir?: string; planner?: Planner; fetcher?: Fetcher; allowedPorts?: () => number[] }

export function buildApp(ctx: Ctx, opts: AppOptions = {}): FastifyInstance {
  ensureInbox(ctx);
  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
  const fetcher: Fetcher = opts.fetcher ?? ((url, init) => fetch(url, init));
  const planner = () => opts.planner ?? claudePlanner(ctx.settings.ai.model);

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin',
    });
    // The Host check stops DNS rebinding; Origin plus a custom header stops cross-site writes.
    const host = req.headers.host ?? '';
    const m = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/.exec(host);
    const ports = opts.allowedPorts?.();
    if (!m || (ports && !ports.includes(Number(m[2] ?? 80)))) throw new AppError(403, 'bad_host', 'FocusQueue only answers on this computer');
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) throw new AppError(403, 'bad_origin', 'Cross-site requests are not allowed');
    if (req.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store');
      if (req.headers['sec-fetch-site'] === 'cross-site') throw new AppError(403, 'bad_origin', 'Cross-site requests are not allowed');
      if (req.method !== 'GET' && req.headers['x-focusqueue'] !== '1') throw new AppError(403, 'missing_header', 'Missing x-focusqueue header');
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: 'invalid_request', message: 'The request could not be read' });
    // Stack frames only: messages could contain task text.
    const e = err as Error;
    console.error(`[focusqueue] ${e.name}`, (e.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 6).join('\n'));
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong. Nothing was saved.' });
  });

  const state = () => ({ focus: viewFocus(ctx), today: viewDay(ctx, ctx.today()).totals });
  const goals = () => ctx.db.all('SELECT id, title, status, created_at FROM goal ORDER BY id DESC').map((g) => ({ id: g.id, title: g.title, status: g.status, createdAt: g.created_at }));

  // Focus ------------------------------------------------------------------
  app.get('/api/focus', () => { reconcile(ctx); return state(); });
  app.post('/api/focus/actions', (req) => {
    const result = act(ctx, parse(Body.action, req.body));
    reconcileDaily(ctx);
    return { ...result, ...state() };
  });
  app.post('/api/focus/selection', (req) => ({ ...focusSelection(ctx, parse(Body.selection, req.body)), ...state() }));
  app.get('/api/day-plan', () => { reconcile(ctx); return viewDayPlan(ctx); });
  app.post('/api/day-plan', (req) => ({ ...startDay(ctx, parse(z.object({ taskIds: z.array(id).min(1).max(500), minutes, current: currentChoice, commandId: command }), req.body)), ...state() }));
  app.post('/api/day-plan/skip', (req) => ({ ...skipDay(ctx, parse(z.object({ commandId: command }), req.body).commandId), ...state() }));
  app.post('/api/day-plan/add', (req) => {
    const b = parse(z.object({ taskIds: z.array(id).min(1).max(500), commandId: command }), req.body);
    return { ...addToDay(ctx, b.taskIds, b.commandId), ...state() };
  });
  app.get('/api/queue', (req) => viewQueue(ctx, parse(z.object({
    goalId: id.optional(), categoryId: id.optional(), tag: str(60).optional(), maxMinutes: z.coerce.number().int().positive().optional(), kind: z.enum(['task', 'review', 'followup']).optional(),
  }), req.query)));

  // Capture and tasks --------------------------------------------------------
  app.post('/api/captures', (req) => ({ ...capture(ctx, parse(Body.capture, req.body)), ...state() }));
  app.post('/api/captures/preview', (req) => preview(ctx, parse(z.object({ text: str(8000).min(1) }), req.body).text));
  app.post('/api/commands', (req) => {
    const undo = applyCommand(ctx, parse(Body.command, req.body));
    return { undo, ...state() };
  });
  app.post('/api/tasks/undo-add', (req) => ({ ...undoAdd(ctx, parse(z.object({ taskIds: z.array(id).min(1).max(500) }), req.body).taskIds), ...state() }));
  app.post('/api/tasks/move', (req) => {
    const moved = moveTasks(ctx, parse(z.object({ taskIds: z.array(id).min(1).max(500), to: z.enum(['queue', 'category']), commandId: command }), req.body));
    reconcileDaily(ctx);
    return { ...moved, ...state() };
  });
  app.get('/api/tasks/:id', (req) => {
    const t = getTask(ctx, param(req));
    return {
      task: viewTask(ctx, t),
      prerequisites: ctx.db.all('SELECT t.id, t.title, t.status FROM dependency d JOIN task t ON t.id = d.prereq_id WHERE d.task_id = ?', t.id),
      reviews: listReviews(ctx, { taskId: t.id }),
      events: ctx.db.all('SELECT action, at, local_date, reversed_by FROM event WHERE task_id = ? ORDER BY id DESC LIMIT 50', t.id)
        .map((e) => ({ action: e.action, at: e.at, date: e.local_date, reversed: e.reversed_by !== null })),
    };
  });
  app.patch('/api/tasks/:id', (req) => {
    const { revision, ...patch } = parse(Body.task, req.body);
    const task = patchTask(ctx, param(req), revision, patch);
    reconcile(ctx);
    return { task };
  });
  app.patch('/api/tasks/:id/follow-up', (req) => {
    patchFollow(ctx, param(req), parse(z.object({ follow, date, stop: z.boolean(), prompt: str(600), again: z.boolean() }).partial(), req.body));
    reconcile(ctx);
    return { reviews: listReviews(ctx, { taskId: param(req) }), ...state() };
  });
  app.post('/api/tasks/:id/recall-prompt', async (req) => {
    const prompt = await suggestRecall(ctx, param(req), planner(), abortOnClose(req));
    return { prompt };
  });

  // Areas and categories -------------------------------------------------------
  app.get('/api/categories', () => ({
    areas: ctx.db.all('SELECT * FROM area ORDER BY position, id').map((a) => ({ id: a.id, name: a.name, priority: a.default_priority, paused: !!a.paused, archived: !!a.archived, follow: a.follow ? JSON.parse(a.follow) : null })),
    categories: categories(ctx).map((c) => ({ ...c, starterSteps: starterSteps(ctx, c.id), blogs: c.id === blogsCategory(ctx) })), suggested: SUGGESTED_AREAS.map((a) => ({ name: a.name, categories: a.categories })), goals: goals(),
  }));
  app.get('/api/shelves', () => ({ shelves: viewShelves(ctx) }));
  app.post('/api/categories/:id/topics', (req) => {
    const b = parse(z.object({ text: str(20000).min(1), sub: str(80).nullable().optional(), commandId: command }), req.body);
    return { ...addTopics(ctx, param(req), b.text, b.commandId, b.sub ?? null), ...state() };
  });
  app.post('/api/categories/:id/file', (req) => {
    const b = parse(z.object({ keys: z.array(z.string().regex(/^[st]\d+$/)).min(1).max(500), sub: str(80).nullable() }), req.body);
    fileTopics(ctx, param(req), b.keys, b.sub);
    return { ok: true };
  });
  app.post('/api/categories', (req) => ({ id: createCategory(ctx, parse(Body.category, req.body)) }));
  app.patch('/api/categories/:id', (req) => { patchCategory(ctx, param(req), parse(Body.categoryPatch, req.body)); reconcile(ctx); return { ok: true }; });
  app.patch('/api/areas/:id', (req) => {
    const { areaId: _a, override: _o, starterSteps: _s, subcategories: _c, ...patch } = parse(Body.categoryPatch, req.body);
    patchArea(ctx, param(req), patch);
    reconcile(ctx);
    return { ok: true };
  });
  app.post('/api/setup', (req) => {
    const b = parse(z.object({ areas: z.array(z.object({ name: str(80).min(1), categories: z.array(str(80).min(1)).max(30) })).max(20), zone: z.string().refine(isValidZone, 'Unknown time zone') }), req.body);
    ctx.saveSettings({ zone: b.zone, setupDone: true });
    seedAreas(ctx, b.areas);
    reconcileDaily(ctx);
    return state();
  });

  // Plans -----------------------------------------------------------------------
  app.get('/api/plans', () => ({ plans: listPlans(ctx), goals: goals() }));
  app.get('/api/plans/:id', (req) => viewPlan(ctx, param(req)));
  app.get('/api/plans/:id/payload', (req) => planPayload(ctx, getCapture(ctx, param(req))));
  app.post('/api/plans/:id/generate', async (req) => {
    const planId = param(req);
    const b = parse(z.object({ engine: z.enum(['claude', 'catalog', 'auto']), goalId: id.optional() }), req.body);
    if (b.goalId) extendGoal(ctx, planId, b.goalId);
    const c = getCapture(ctx, planId);
    if (c.status === 'accepted') return viewPlan(ctx, planId);
    if (!['saved', 'planning', 'draft'].includes(c.status)) throw new AppError(409, 'plan_closed', 'This plan is already finished');
    const engine = b.engine === 'auto' ? (ctx.settings.ai.enabled ? 'claude' : 'catalog') : b.engine;
    const raw = engine === 'claude' ? await planWithClaude(ctx, c, planner(), abortOnClose(req)) : catalogPlan(ctx, c);
    const saved = saveDraft(ctx, planId, raw, engine);
    const topics = parseTopics(c.input).length > 0;
    if (topics) addTopicCategories(ctx, saved);
    const draft = viewPlan(ctx, planId).draft!;
    // Bare topics and "add them to my queue" are consent for the clear items only.
    const direct = topics || briefHints(c.input).direct;
    const keys = autoKeys(draft);
    if (direct && keys.length) acceptPlan(ctx, planId, { keys, commandId: `${c.request_id}:direct` });
    return { ...viewPlan(ctx, planId), ...(direct ? { direct: true } : {}) };
  });
  app.put('/api/plans/:id', (req) => {
    const b = parse(z.object({ plan: z.unknown(), cardCap: z.number().int().min(5).max(60).optional() }), req.body);
    const old = viewPlan(ctx, param(req)).draft;
    saveDraft(ctx, param(req), b.plan, old?.source ?? 'manual', b.cardCap ?? old?.cardCap);
    return viewPlan(ctx, param(req));
  });
  app.post('/api/plans/:id/accept', (req) => {
    const receipt = acceptPlan(ctx, param(req), parse(Body.accept, req.body));
    reconcileDaily(ctx);
    return { receipt, plan: viewPlan(ctx, param(req)), ...state() };
  });
  app.delete('/api/plans/:id', (req) => { discardPlan(ctx, param(req)); return { ok: true }; });

  // Interviews, daily plan, reading ----------------------------------------------
  app.get('/api/interviews', () => ({ interviews: listInterviews(ctx), crunch: crunchPlan(ctx) }));
  app.post('/api/interviews', (req) => { const interview = saveInterview(ctx, null, parse(Body.interview, req.body)); reconcileDaily(ctx); return { interview }; });
  app.patch('/api/interviews/:id', (req) => { const interview = saveInterview(ctx, param(req), parse(Body.interview, req.body)); reconcileDaily(ctx); return { interview }; });
  app.get('/api/daily-plan', () => viewDaily(ctx));
  app.post('/api/daily-plan/reconcile', () => { reconcileDaily(ctx); return viewDaily(ctx); });
  app.patch('/api/daily-plan/:target', (req) => { defineTarget(ctx, (req.params as { target: string }).target, parse(Body.target, req.body)); return viewDaily(ctx); });
  app.get('/api/reading', () => viewReading(ctx));
  app.post('/api/reading/refresh', async (req) => {
    const results = await refresh(ctx, fetcher, parse(z.object({ verify: str(80), verifyAll: z.boolean(), force: z.boolean() }).partial(), req.body));
    reconcileDaily(ctx);
    return { results, ...viewReading(ctx) };
  });
  const reading = () => { reconcileDaily(ctx); return viewReading(ctx); };
  app.post('/api/articles', (req) => { addArticle(ctx, parse(z.object({ url: str(500).min(1), title: str(300).min(1) }), req.body)); return reading(); });
  app.patch('/api/articles/:id', (req) => { setArticleState(ctx, param(req), parse(z.object({ state: z.enum(['unread', 'read', 'dismissed']) }), req.body).state); return reading(); });
  app.post('/api/articles/:id/order', (req) => { orderArticle(ctx, param(req), parse(z.object({ to: z.enum(['top', 'up', 'down', 'remove']) }), req.body).to); return reading(); });
  app.post('/api/articles/:id/queue', (req) => ({ result: queueArticle(ctx, param(req), parse(z.object({ commandId: command }), req.body).commandId), ...viewReading(ctx) }));
  app.post('/api/articles/:id/today', (req) => ({ result: readToday(ctx, param(req), parse(z.object({ commandId: command }), req.body).commandId), ...viewReading(ctx) }));

  // Routines, reviews, history -------------------------------------------------------
  app.get('/api/routines', () => ({ routines: listRoutines(ctx) }));
  app.post('/api/routines/preview', (req) => ({ dates: previewDates(ctx, parse(Body.routine, req.body)) }));
  app.post('/api/routines', (req) => { const routineId = saveRoutine(ctx, null, parse(Body.routine, req.body)); reconcile(ctx); return { id: routineId, routines: listRoutines(ctx) }; });
  app.put('/api/routines/:id', (req) => { saveRoutine(ctx, param(req), parse(Body.routine, req.body)); reconcile(ctx); return { routines: listRoutines(ctx) }; });
  app.get('/api/reviews', (req) => ({ reviews: listReviews(ctx, parse(z.object({ taskId: id.optional(), categoryId: id.optional() }), req.query)) }));
  app.post('/api/reviews/:id/attempt', (req) => {
    const b = parse(z.object({ outcome: z.enum(['recalled', 'helped', 'failed']), notes: str(20000).optional(), revision: z.number().int(), commandId: command }), req.body);
    const taskId = param(req);
    const f = readFocus(ctx);
    // The current card goes through the focus loop so that the next card is chosen in the same transaction.
    if (f.current_id === taskId) return { ...act(ctx, { action: 'done', taskId, revision: b.revision, commandId: b.commandId, options: { outcome: b.outcome, notes: b.notes } }), ...state() };
    const scheduled = ctx.command(b.commandId, 'review:attempt', () => {
      const t = getTask(ctx, taskId);
      if (t.revision !== b.revision) throw new AppError(409, 'stale_task', 'This review changed elsewhere. Reload and try again.');
      return recordAttempt(ctx, t, b.outcome, b.notes);
    });
    reconcileDaily(ctx);
    return { scheduled, ...state() };
  });
  const historyFilter = z.object({ areaId: id.optional(), categoryId: id.optional(), goalId: id.optional() });
  app.get('/api/history', (req) => {
    const q = parse(historyFilter.extend({ date: date.optional() }), req.query);
    return viewDay(ctx, q.date ?? ctx.today(), q);
  });
  app.get('/api/history/export', (req, reply) => {
    const q = parse(historyFilter.extend({ from: date, to: date, format: z.enum(['md', 'csv']) }), req.query);
    const days = range(ctx, q.from, q.to, q);
    const name = `focusqueue-${q.from}${q.to === q.from ? '' : `-to-${q.to}`}.${q.format}`;
    return reply.header('content-disposition', `attachment; filename="${name}"`).type(q.format === 'csv' ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8').send(q.format === 'csv' ? toCsv(days) : toMarkdown(days));
  });

  // Settings and backups ---------------------------------------------------------------
  app.get('/api/settings', () => ctx.settings);
  app.patch('/api/settings', (req) => {
    const patch = parse(Body.settings, req.body) as Partial<Settings>;
    patch.reading?.sources.forEach(checkSource);
    // A source can only become enabled by passing verification.
    for (const s of patch.reading?.sources ?? []) if (s.enabled && !ctx.settings.reading.sources.some((o) => o.feedUrl === s.feedUrl && o.verifiedAt)) s.enabled = false;
    ctx.db.tx(() => ctx.saveSettings(patch));
    reconcileDaily(ctx);
    return ctx.settings;
  });
  app.get('/api/backups', () => ({ backups: listBackups(ctx) }));
  app.post('/api/backups', () => { manualBackup(ctx); return { backups: listBackups(ctx) }; });
  app.post('/api/backups/:name/restore', (req) => ({ ...restoreByName(ctx, (req.params as { name: string }).name), ...state() }));

  if (opts.webDir && existsSync(opts.webDir)) {
    void app.register(fastifyStatic, { root: opts.webDir });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') || req.method !== 'GET'
      ? reply.status(404).send({ error: 'not_found', message: 'Not found' }) : reply.sendFile('index.html')));
  }
  return app;
}

/** Aborts a slow generation when the browser cancels the request. */
function abortOnClose(req: FastifyRequest): AbortSignal {
  const c = new AbortController();
  req.raw.socket.once('close', () => c.abort());
  return c.signal;
}

/** Local scheduler: launch, wake from sleep and each minute all look the same. */
export function startScheduler(ctx: Ctx, fetcher: Fetcher = (url, init) => fetch(url, init)): () => void {
  let refreshed = '';
  const tick = () => {
    try {
      heartbeat(ctx);
      if (refreshed !== ctx.today()) {
        refreshed = ctx.today();
        ensureBlogs(ctx);
        // New posts come first, so that the day's reading is chosen from them.
        void refresh(ctx, fetcher).catch(() => {}).then(() => reconcileDaily(ctx)).catch((err) => console.error(`[focusqueue] scheduler: ${(err as Error).name}`));
      } else reconcileDaily(ctx);
      dailyBackup(ctx);
    } catch (err) {
      console.error(`[focusqueue] scheduler: ${(err as Error).name}`);
    }
  };
  tick();
  const timer = setInterval(tick, MINUTE);
  return () => clearInterval(timer);
}
