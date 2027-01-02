#!/usr/bin/env node
/**
 * FocusQueue from the terminal. Uses the same core as the server, so every
 * rule (idempotency, validation, one current task) applies here too.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getBackupDir, getDataDir } from './path-resolver.mjs';

const HELP = `Usage: npm run fq -- <command>   (or: node fq.mjs <command>)

  focus                         Show the current task
  start | pause | skip          Act on the current task
  done [--notes "..."] [--outcome recalled|helped|failed]
  later [15m|1h|tomorrow]       Bring the current task back later
  routines                      Routines, with their IDs and steps
  routine "Title" --category "Area/Name" --at 07:00 [--minutes N]
          [--days daily|weekdays|0,6] [--from YYYY-MM-DD] [--id N]
                                Add a routine, or change the one with that ID
  capture "text" [--as task|planning]
  steps <id|current|daily:dsa|routine:N>
                                Show the steps of a task, and suggested ones
  steps <id|...> "A" "B"        Set them, in order. Begin one with
                                "Start:" or "Finish:" to place it in that phase
  queue                         Ready tasks and why the others are not
  topics ["Area/Name"]          Topics kept in each category, with their task IDs
  topics "Area/Name" add "A" "B"  Add topics to a category without queueing them
  pull <id> [<id> ...]          Move topics from their category into the queue
  putback <id> [<id> ...]       Move topics from the queue back to their category
  reading                       Today's blog post, then what comes next
  reading check                 Check every blog's feed and turn on those that work
  reading refresh               Fetch new posts now
  reading queue <id>            Add a post to the queue as well
  reading next|today|skip <id>  Put a post first, read it today, or skip it
  reading add <link> "Title"    Add a post by hand, as the next one
  reviews                       Review series and their due dates
  today [--date YYYY-MM-DD]     Daily record
  export --from D --to D [--format md|csv] [--out FILE]

  plans                         Open drafts
  plan <id>                     Show one draft
  plan <id> payload             What Claude would receive for it
  plan <id> import <file.json>  Validate a plan and save it as a draft
  plan <id> catalog             Draft from the local system design catalog
  plan <id> accept [--keys a,b] [--start [--switch] | --keep]
                                --keep leaves the cards in their categories
  categories                    Valid category paths for plans
  category "Area/Name"          Add a category

  backup                        Save a backup now
  backups                       List backups
  restore <name>                Replace live data (stop the server first)

  --json                        Machine-readable output`;

const { values: o, positionals: [cmd, ...rest] } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, as: { type: 'string' }, notes: { type: 'string' }, outcome: { type: 'string' },
    date: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, format: { type: 'string' }, out: { type: 'string' },
    keys: { type: 'string' }, start: { type: 'boolean' }, keep: { type: 'boolean' }, switch: { type: 'boolean' },
    category: { type: 'string' }, at: { type: 'string' }, minutes: { type: 'string' }, days: { type: 'string' }, id: { type: 'string' },
  },
});
if (!cmd || o.help) {
  console.log(HELP);
  process.exit(0);
}

const { Ctx, AppError } = await import('./server/context.ts');
const { Store } = await import('./server/db.ts');
const focus = await import('./server/focus.ts');
const { capture } = await import('./server/capture.ts');
const plans = await import('./server/plans.ts');
const history = await import('./server/history.ts');
const { listReviews } = await import('./server/reviews.ts');
const { addTopics, viewShelves } = await import('./server/shelves.ts');
const { categories, createCategory, ensureInbox, findCategory, getTask, patchTask, viewTask } = await import('./server/tasks.ts');
const backups = await import('./server/backup.ts');
const { planPayload } = await import('./server/ai.ts');
const { defineTarget, queueArticle, readToday, reconcileDaily, viewReading } = await import('./server/daily.ts');
const reading = await import('./server/reading.ts');
const { suggestSteps } = await import('./server/steps.ts');
const { listRoutines, saveRoutine } = await import('./server/routines.ts');
const { isDate, localDate, localTime } = await import('./server/time.ts');

const dataDir = getDataDir();
const ctx = new Ctx(new Store(join(dataDir, 'focusqueue.db'), getBackupDir()), { backupDir: getBackupDir() });
ensureInbox(ctx);

const fail = (message) => { throw new AppError(422, 'usage', message); };
const print = (data, text) => console.log(o.json ? JSON.stringify(data, null, 2) : text);
const when = (ms) => `${localDate(ms, ctx.zone)} ${localTime(ms, ctx.zone)}`;

function showFocus(message) {
  const f = focus.viewFocus(ctx);
  const t = f.current;
  print(f, [message, t
    ? [`${t.running ? 'Working on' : 'Now'}: ${t.title}`, `  ${t.area} / ${t.category}${t.estimate ? `, ${t.estimate} min` : ''}`, ...t.checklist.map((s, n) => `  ${n + 1}. ${s}`), t.doneWhen && `  Done when: ${t.doneWhen}`, `  Why now: ${t.reason}`].filter(Boolean).join('\n')
    : f.nextRelease ? `Nothing is ready. Next: “${f.nextRelease.title}” at ${when(f.nextRelease.at)}` : `No current task (${f.state.replace('_', ' ')})`].filter(Boolean).join('\n'));
}
function act(action, options = {}) {
  const f = focus.viewFocus(ctx);
  if (!f.current) fail('There is no current task');
  const r = focus.act(ctx, { action, taskId: f.current.id, revision: f.revision, commandId: randomUUID(), options });
  reconcileDaily(ctx);
  showFocus(r.message);
}
function move(to) {
  const ids = rest.map(Number);
  if (!ids.length || !ids.every((n) => Number.isInteger(n) && n > 0)) fail('Pass task IDs. “fq topics” lists them.');
  const r = focus.moveTasks(ctx, { taskIds: ids, to, commandId: randomUUID() });
  reconcileDaily(ctx);
  print(r, `${r.topics} topic(s) ${to === 'queue' ? 'moved into the queue' : 'put back'}${r.needed.length ? `, including ${r.needed.join(', ')}, which has to come first` : ''}`);
}
const showDraft = (p) => {
  const d = p.draft;
  if (!d) return print(p, `Plan ${p.id} (${p.status}): ${p.input}\nNo draft yet.`);
  print(p, [`Plan ${p.id}: ${d.goal}`, `${d.items.length} exercises, ${d.cardCount} cards, ${d.totalMinutes} min`, ...d.questions.map((q) => `? ${q}`), ...d.notes.map((n) => `! ${n}`),
    ...d.items.flatMap((i) => [`\n[${i.key}] ${i.title}  (${i.category})`, ...i.cards.map((c) => `   ${String(c.estimateMinutes).padStart(3)} min  ${c.title}`), ...i.issues.map((x) => `   ! ${x}`), ...(i.match?.state === 'open' ? [`   = already queued as “${i.match.title}”`] : [])])].join('\n'));
};

const commands = {
  focus() { focus.reconcile(ctx); showFocus(); },
  start: () => act('start'), pause: () => act('pause'), skip: () => act('skip'),
  done: () => act('done', { ...(o.notes ? { notes: o.notes } : {}), ...(o.outcome ? { outcome: o.outcome } : {}) }),
  later: () => act('later', { preset: ['15m', '1h', 'tomorrow'].includes(rest[0] ?? '1h') ? rest[0] ?? '1h' : fail('Use 15m, 1h or tomorrow') }),
  steps() {
    const [which, ...steps] = rest;
    const list = (title, checklist, suggested) => print({ title, checklist, suggested }, [title, ...(checklist.length ? checklist.map((s, n) => `  ${n + 1}. ${s}`) : ['  No steps yet']),
      ...(suggested ? ['Suggested:', ...suggested.steps.map((s) => `  - ${s}`), ...suggested.asks.map((a) => `  Ask for {${a.name}}: ${a.label}`)] : [])].join('\n'));
    if (which?.startsWith('daily:')) {
      const find = () => ctx.settings.daily.find((t) => t.id === which.slice(6) && ['custom', 'reading'].includes(t.kind)) ?? fail('Use daily:rds, daily:dsa or daily:reading');
      const target = find();
      if (steps.length) defineTarget(ctx, target.id, { steps: steps.map((s) => s.trim()).filter(Boolean) });
      return list(`${target.label}, every day`, find().steps ?? [], steps.length ? null : suggestSteps(target.label, target.definition ?? ''));
    }
    if (which?.startsWith('routine:')) {
      const find = () => listRoutines(ctx).find((r) => r.id === Number(which.slice(8))) ?? fail('No such routine. “fq routines” lists them.');
      const { id, ...r } = find();
      if (steps.length) { saveRoutine(ctx, id, { ...r, steps: steps.map((s) => s.trim()).filter(Boolean) }); focus.reconcile(ctx); }
      return list(r.title, find().steps, steps.length ? null : suggestSteps(categories(ctx).find((c) => c.id === r.categoryId).name, r.title));
    }
    const id = which === 'current' ? focus.viewFocus(ctx).current?.id ?? fail('There is no current task') : Number(which);
    if (!Number.isInteger(id) || id < 1 || steps.some((s) => !s.trim())) fail('Pass a task ID, “current” or “daily:dsa”, then each step in quotes');
    if (!steps.length) { const t = viewTask(ctx, getTask(ctx, id)); return list(t.title, t.checklist, suggestSteps(t.category, t.title)); }
    const t = patchTask(ctx, id, getTask(ctx, id).revision, { checklist: steps.map((s) => s.trim()) });
    list(t.title, t.checklist, null);
  },
  routines() {
    const r = listRoutines(ctx);
    const days = (d) => (d.length === 7 ? 'every day' : d.map((n) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][n]).join(', '));
    print(r, r.map((x) => `${String(x.id).padStart(3)}  ${x.title}\n     ${days(x.days)} at ${x.startTime}${x.duration ? `, ${x.duration} min` : ''}, ${x.steps.length} steps${x.startDate > ctx.today() ? `, from ${x.startDate}` : ''}${x.active ? '' : ', paused'}`).join('\n') || 'No routines yet');
  },
  routine() {
    const old = o.id ? listRoutines(ctx).find((r) => r.id === Number(o.id)) ?? fail('No such routine. “fq routines” lists them.') : null;
    if (!old && (!rest[0] || !o.category || !o.at)) fail('A new routine needs a title, --category and --at');
    const category = o.category ? findCategory(ctx, o.category) ?? fail(`No category matches “${o.category}”`) : null;
    if (o.minutes && !(Number(o.minutes) >= 1 && Number(o.minutes) <= 1440 && Number.isInteger(Number(o.minutes)))) fail('--minutes takes 1 to 1440');
    const days = !o.days ? old?.days ?? [0, 1, 2, 3, 4, 5, 6] : o.days === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : o.days === 'weekdays' ? [1, 2, 3, 4, 5] : o.days.split(',').map(Number);
    const { id: _id, ...base } = old ?? {};
    const id = saveRoutine(ctx, old?.id ?? null, { ...base, title: rest[0] ?? old.title, categoryId: category?.id ?? old.categoryId, days, startTime: o.at ?? old.startTime,
      duration: o.minutes ? Number(o.minutes) : old?.duration ?? null, startDate: o.from ?? old?.startDate });
    focus.reconcile(ctx);
    reconcileDaily(ctx);
    print({ id }, `${old ? 'Changed' : 'Added'} routine ${id}: ${rest[0] ?? old.title}`);
  },
  capture() {
    if (!rest.length) fail('Pass the text to capture');
    if (o.as && !['task', 'planning'].includes(o.as)) fail('--as takes task or planning');
    const r = capture(ctx, { text: rest.join(' '), requestId: randomUUID(), as: o.as ?? 'auto' });
    focus.reconcile(ctx);
    const open = 'Open the app to finish it, or pass --as task to save it as written.';
    print(r, { task: () => `Saved: ${r.task.title} (${r.interpreted.join(', ')})`, planning: () => `${r.topics ? `Topics: ${r.topics.join(', ')}. ` : ''}Saved as plan ${r.captureId}. Next: fq plan ${r.captureId} catalog, or import a plan.`,
      confirm: () => `Not added yet. ${r.questions.join(' ')} ${open}`, duplicate: () => `Not added. “${r.existing.title}” is already open${r.existing.shelved ? ` in ${r.existing.category}. To queue it: fq pull ${r.existing.id}` : ''}.`,
      routine: () => `This looks like a routine. ${open}`, command: () => `This looks like a command: ${r.command.label}. ${open}` }[r.kind]());
  },
  queue() {
    focus.reconcile(ctx);
    const q = focus.viewQueue(ctx);
    print(q, [...q.eligible.map((t) => `${String(t.rank).padStart(3)}. ${t.title}\n     ${t.effectivePriority}, ${t.area} / ${t.category}. ${t.reason}`), ...q.excluded.filter((t) => t.group !== 'shelved').map((t) => `  -  ${t.title}\n     ${t.reason}`)].join('\n') || 'The queue is empty');
  },
  topics() {
    const only = rest[0] && (findCategory(ctx, rest[0]) ?? fail(`No category matches “${rest[0]}”`));
    if (rest[1] === 'add') {
      if (rest.length < 3) fail('Pass at least one topic');
      const r = addTopics(ctx, only.id, rest.slice(2).join('\n'), randomUUID());
      return print(r, `${r.taskIds.length} added to ${only.path}${r.skipped.length ? `. Already there: ${r.skipped.join(', ')}` : ''}`);
    }
    if (rest[1]) fail(`Unknown topics command: ${rest[1]}`);
    focus.reconcile(ctx);
    const shelves = viewShelves(ctx).filter((s) => (only ? s.id === only.id : s.kept.length + s.queued.length));
    const line = (t) => `   ${String(t.taskIds[0]).padStart(5)}  ${t.title}${t.cards > 1 ? ` (${t.cards - t.done} cards left)` : ''}`;
    print(shelves, shelves.map((s) => [`${s.area}/${s.name}`, `  In the category: ${s.kept.length}`, ...s.kept.map(line), `  In the queue: ${s.queued.length}`, ...s.queued.map(line)].join('\n')).join('\n') || 'No topics yet');
  },
  pull: () => move('queue'),
  putback: () => move('category'),
  async reading() {
    const [what, ...args] = rest;
    const id = () => (Number.isInteger(Number(args[0])) && Number(args[0]) > 0 ? Number(args[0]) : fail('Pass the ID of a post. “fq reading” lists them.'));
    const lines = [];
    if (what === 'check' || what === 'refresh') {
      const results = await reading.refresh(ctx, (url, init) => fetch(url, init), what === 'check' ? { verifyAll: true } : { force: true });
      lines.push(...results.map((r) => `${r.ok ? 'ok    ' : 'failed'}  ${r.name}: ${r.ok ? `${r.added} new` : r.error}`), '');
    } else if (what === 'next') reading.orderArticle(ctx, id(), 'top');
    else if (what === 'today') { if (!readToday(ctx, id()).today) lines.push('Not today. It comes next.', ''); }
    else if (what === 'queue') queueArticle(ctx, id());
    else if (what === 'skip') reading.setArticleState(ctx, id(), 'dismissed');
    else if (what === 'add') reading.addArticle(ctx, { url: args[0] ?? fail('Pass the link and the title'), title: args[1] ?? '' });
    else if (what) fail(`Unknown reading command: ${what}`);
    reconcileDaily(ctx);
    const v = viewReading(ctx);
    const line = (a) => `${String(a.id).padStart(5)}  ${a.title}\n       ${a.publisher}${a.publishedAt ? `, ${localDate(a.publishedAt, ctx.zone)}` : ''}`;
    const t = v.today;
    lines.push(`Today: ${!t ? 'the daily reading target is off' : t.article ? `${t.article.title} (${t.article.publisher})${t.status === 'done' ? ', done' : ''}` : t.reason ?? 'nothing yet'}`);
    if (v.queued.length) lines.push('In the queue:', ...v.queued.map(line));
    if (v.next.length) lines.push('Up next:', ...v.next.map(line));
    lines.push('Newest:', ...v.latest.slice(0, 15).map(line));
    print(v, lines.join('\n'));
  },
  reviews() {
    const r = listReviews(ctx);
    print(r, r.map((x) => `${x.title}: ${x.passed}/${x.rounds} (${x.states.join(', ')})${x.nextDue ? `, next ${x.nextDue}` : ''}`).join('\n') || 'No reviews yet');
  },
  today() {
    const date = o.date ?? ctx.today();
    if (!isDate(date)) fail('Use a date like 2026-12-29');
    const day = history.viewDay(ctx, date);
    print(day, history.toMarkdown([day]));
  },
  export() {
    const from = o.from ?? ctx.today();
    const to = o.to ?? from;
    if (!isDate(from) || !isDate(to)) fail('Use dates like 2026-12-29');
    if (o.format && !['md', 'csv'].includes(o.format)) fail('--format takes md or csv');
    const days = history.range(ctx, from, to);
    const text = o.format === 'csv' ? history.toCsv(days) : history.toMarkdown(days);
    if (!o.out) return process.stdout.write(text);
    if (existsSync(o.out)) fail(`${o.out} already exists`);
    writeFileSync(o.out, text, { mode: 0o600 });
    console.log(`Wrote ${resolve(o.out)}`);
  },
  plans() { const p = plans.listPlans(ctx); print(p, p.map((x) => `${x.id}: ${x.draft?.goal ?? x.input}`).join('\n') || 'No open plans'); },
  plan() {
    const id = Number(rest[0]);
    if (!Number.isInteger(id)) fail('Pass a plan ID. “fq plans” lists them.');
    const save = (raw, source) => { plans.saveDraft(ctx, id, raw, source); showDraft(plans.viewPlan(ctx, id)); };
    switch (rest[1]) {
      case undefined: return showDraft(plans.viewPlan(ctx, id));
      case 'payload': return console.log(JSON.stringify(planPayload(ctx, plans.getCapture(ctx, id)), null, 2));
      case 'catalog': return save(plans.catalogPlan(ctx, plans.getCapture(ctx, id)), 'catalog');
      case 'import': {
        if (!rest[2]) fail('Pass a JSON file');
        let raw;
        try { raw = JSON.parse(readFileSync(rest[2], 'utf8')); } catch (e) { fail(`Could not read ${rest[2]}: ${e.message}`); }
        return save(raw, 'import');
      }
      case 'accept': {
        const { draft } = plans.viewPlan(ctx, id);
        if (!draft) fail('This plan has no draft');
        const keys = o.keys ? o.keys.split(',') : plans.autoKeys(draft);
        if (!keys.length) fail(`Nothing can be added yet. “fq plan ${id}” shows what each item needs.`);
        const r = plans.acceptPlan(ctx, id, { keys, mode: o.start ? 'start' : o.keep ? 'category' : 'queue', ...(o.switch ? { current: 'switch' } : {}), commandId: randomUUID() });
        focus.reconcile(ctx);
        return print(r, `${r.added} added as ${r.cards} cards, ${r.linked.length} already queued, ${r.held.length} held for review, ${r.remaining} still in draft`);
      }
      default: return fail(`Unknown plan command: ${rest[1]}`);
    }
  },
  categories() { const c = categories(ctx).filter((x) => !x.archived).map((x) => x.path); print(c, c.join('\n')); },
  category() {
    const [area, name, extra] = (rest[0] ?? '').split('/').map((s) => s.trim());
    if (!area || !name || extra !== undefined) fail('Pass a path like "Personal/Home"');
    print({ id: createCategory(ctx, { area, name }) }, `Added ${area}/${name}`);
  },
  backup() { const name = backups.manualBackup(ctx); print({ name }, `Saved ${join(getBackupDir(), name)}`); },
  backups() { const b = backups.listBackups(ctx); print(b, b.map((x) => `${x.name}  ${Math.ceil(x.size / 1024)} KB`).join('\n') || 'No backups yet'); },
  restore() {
    if (!rest[0]) fail('Name a backup. “fq backups” lists them.');
    const pid = existsSync(join(dataDir, 'server.pid')) && Number(readFileSync(join(dataDir, 'server.pid'), 'utf8'));
    let running = false;
    try { if (pid) { process.kill(pid, 0); running = true; } } catch { /* the PID file is stale */ }
    if (running) fail('Stop the FocusQueue server first, or restore from Settings > General');
    const { safety } = backups.restoreByName(ctx, rest[0]);
    print({ safety }, `Restored ${rest[0]}. Your previous data is in ${safety}`);
  },
};

try {
  if (!Object.hasOwn(commands, cmd)) fail(`Unknown command: ${cmd}. Run with --help.`);
  await commands[cmd]();
} catch (e) {
  if (!(e instanceof AppError)) throw e;
  if (o.json) console.log(JSON.stringify({ error: e.code, message: e.message }));
  else console.error(e.code === 'confirm_scope' ? `${e.message} Add --switch to switch now.` : e.message);
  process.exitCode = 1;
} finally {
  ctx.db.close();
}
