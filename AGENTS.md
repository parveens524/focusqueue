# FocusQueue

A local-first, single-user task manager. React interface, Fastify server, SQLite, and an optional Claude planner. Agents can also drive it through `fq.mjs`.

## Working for the user

- Read `modes/_shared.md`, then the mode for the request. If `modes/_custom.md` exists, its rules take precedence, except over the data contract.
- Change tasks only through `node fq.mjs` (add `--json` to parse the result). Never write to `data/focusqueue.db`.
- Show a plan before accepting it, unless the user asked for it to be added directly.
- Do not mark tasks done, record review outcomes, or restore a backup unless the user says so.

| Request | Mode |
|---|---|
| Save a task | `modes/capture.md` |
| Break a task into small steps | `modes/steps.md` |
| Break down a goal | `modes/plan.md` |
| What now, start, done, later | `modes/focus.md` |
| Practice a due review | `modes/review.md` |
| Daily record, daily targets | `modes/daily.md` |
| Prepare for an interview | `modes/interview.md` |
| Engineering reading | `modes/reading.md` |

## Working on the code

- `npm run check` must pass. Tests named `T01` to `T34` match the requirements; keep the IDs.
- Node runs `server/*.ts` directly. Use erasable TypeScript only (no enums or parameter properties) and `.ts` import extensions.
- All state changes go through `ctx.command` or `ctx.db.tx`. Focus changes check `focus.revision`.
- Take the time from `ctx.now()`, never `Date.now()`, in `server/`.
- Model output is untrusted. It reaches the queue only through `validateDraft` and `acceptPlan`.
- See `docs/ARCHITECTURE.md` for the design and `DATA_CONTRACT.md` for file ownership.
