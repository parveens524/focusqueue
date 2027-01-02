# Architecture

```
browser (web/) ── HTTP on 127.0.0.1 ── server/app.ts ─┐
terminal or agent ── fq.mjs ──────────────────────────┤
                                                      ├─ core (server/*.ts) ── SQLite (data/)
scheduler, every minute ── startScheduler ────────────┘         │
                                                                ├─ Claude API (only when on)
                                                                └─ publisher feeds (only when verified)
```

| Module | Job |
|---|---|
| `db.ts`, `context.ts` | Schema, transactions, settings, injectable clock, idempotent commands, event log |
| `tasks.ts` | Tasks, categories, dependencies, duplicates |
| `selection.ts` | Ranks every open task and gives a reason for each one, eligible or not |
| `steps.ts` | The Start, Do and Finish phases of a task's steps |
| `dayplan.ts`, `fit.ts` | What could be done today, and what fits into the time there is |
| `shelves.ts` | Which topics wait in their category and which are in the queue |
| `focus.ts` | The current card and every action on it |
| `reviews.ts`, `routines.ts` | Revision series and follow-ups; recurring occurrences |
| `parse.ts`, `capture.ts` | Free text to a task, routine, command or planning request |
| `plans.ts`, `ai.ts` | Draft validation and acceptance; catalog and Claude as sources |
| `interviews.ts`, `daily.ts`, `reading.ts` | Interview ordering, daily slots, article feeds |
| `history.ts`, `backup.ts` | Daily record and export; backup and restore |

## Decisions

- **One current card.** The `focus` table has one row. Each change raises its `revision`. A client holding an old revision gets `409 stale_focus` and reloads.
- **Today's plan is a scope.** The picked task IDs are stored with their date in the `dayPlan` setting. On any other date the scope counts as empty, so an old plan cannot filter a new day.
- **In the queue or in a category.** `task.shelved` is separate from status. A shelved task is open and keeps its deadline, notes and progress, but is never offered. The cards of one exercise move together, and pulling a topic also pulls whatever it still needs.
- **Subcategories are labels.** They and a category's starter steps live in the `setting` table, as `subcategories:<id>` and `starterSteps:<id>`. They only arrange the Categories screen and fill in new tasks, so ranking never reads them and older versions can still open the database.
- **Retries are safe.** Every write carries a command ID. Its result is stored in the same transaction, so a repeat returns the stored result.
- **History is events.** Undo marks events as reversed rather than deleting them, so past days stay explainable.
- **One post a day, newest first.** The posts a user puts first are kept in order in the `readingNext` setting, and everything else follows by publication date. Posts live in a category that is created once after setup and remembered by the reading target, so it can be renamed or moved. A post becomes a task only when it is queued. Putting it back shelves that task, and the post waits in the list again. Swapping today's post does the same to the old one. Posts from blogs marked `topicsOnly` are suggested only if they match a topic.
- **Time.** Instants are UTC milliseconds. Dates are local to the configured zone. Each event keeps the local date it happened on.
- **Launch, wake and midnight are one path.** `reconcile` is idempotent and brings routines, reviews and slots up to date.
- **A gap is not work.** If the server misses its heartbeat for over five minutes while a timer runs, the time after the last heartbeat is excluded until the user counts it.
- **Claude only drafts.** The response must match a JSON schema, then pass the same validation as an imported file. The tasks are created by `acceptPlan`, after the user accepts.
- **Loopback only.** The server checks `Host` and `Origin`, and writes need a custom header. That blocks other websites. It does not protect against other programs on this computer.
