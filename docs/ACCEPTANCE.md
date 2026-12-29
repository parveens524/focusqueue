# Acceptance tests

Each requirement test has an automated test with the same ID. Run one with `node --test --test-name-pattern=T24 "tests/*.test.ts"`.

| Test | Expected | File |
|---|---|---|
| T01 · Accept the sample plan twice with the same command ID | Exactly four tasks, 90 estimated minutes, one dependency and one focus card | `tests/plans.test.ts` |
| T02 · Run the worked queue at 10 a.m. | Review first, gym excluded, retry exercise blocked | `tests/focus.test.ts` |
| T03 · Raise DSA to Urgent while design is running | Design stays current. DSA leads the next eligible non-deadline choices. | `tests/focus.test.ts` |
| T04 · Complete from two tabs concurrently | One completion event and one next card. No second task completed. | `tests/focus.test.ts` |
| T05 · Snooze the only task for 15 minutes | Waiting state with wake time, then automatic return if selection is enabled | `tests/focus.test.ts` |
| T06 · Add a circular dependency or malformed AI plan | Clear validation error and zero partial tasks | `tests/focus.test.ts`, `tests/plans.test.ts` |
| T07 · Restart twice after three missed yoga days | Three missed records and one occurrence today, with no duplicates | `tests/reviews.test.ts` |
| T08 · Complete at 00:05 after starting at 23:55 | Five tracked minutes each day and one completion on the second day | `tests/focus.test.ts` |
| T09 · Undo yesterday's completion today | Yesterday's count decreases. Current work stays put. Recompletion counts once today. | `tests/focus.test.ts` |
| T10 · Stop the model and disconnect the network | Manual capture, selection, completion, history and export still work | `tests/app.test.ts` |
| T11 · End day, restart, then resume | No card until Resume, then the highest-ranked eligible task appears | `tests/focus.test.ts` |
| T12 · Restore a backup into an empty data directory | Tasks, current card, routines, history and preferences match the snapshot | `tests/app.test.ts` |
| T13 · Filter to an empty category with urgent work elsewhere | Explain the filter and show a deadline warning without switching scope | `tests/focus.test.ts` |
| T14 · Skip the only task | No immediate repeat. Resume and Later remain available. | `tests/focus.test.ts` |
| T15 · Finish a learning task twice with the same command ID | Original stays done and exactly one next-day review appears in Upcoming. | `tests/reviews.test.ts` |
| T16 · Snooze a due review past midnight | Same review becomes overdue with zero attempts. No duplicate or credit. | `tests/reviews.test.ts` |
| T17 · Need help on 30 Dec, succeed on 31 Dec | Two attempts, one passed round, next due 3 Jan. | `tests/reviews.test.ts` |
| T18 · Complete the final round or one-off follow-up | History remains accessible with no extra successor. | `tests/reviews.test.ts` |
| T19 · Undo a successful review before its successor starts | Restore the prior round, remove the successor and correct Today. | `tests/reviews.test.ts` |
| T20 · Finish yoga with default habit settings | Only the routine generates another occurrence. | `tests/reviews.test.ts` |
| T21 · Ask for 12 Principal designs including Uber and Twitter | Both included, 12 distinct scenarios with 24 short cards at 45 minutes per scenario, one category with topic tags and no extra parent card. | `tests/plans.test.ts` |
| T22 · Accept three of 12 independent draft cards | Three queued, nine remain in draft, one current card at most. | `tests/plans.test.ts` |
| T23 · Directly add 12 scenarios twice with the same request ID | One batch saved. Existing current task remains in place. | `tests/plans.test.ts` |
| T24 · Focus on three queued designs starting with Twitter | Twitter first after any required switch confirmation. Nine others remain queued outside the subset. | `tests/plans.test.ts` |
| T25 · Complete Uber only | Only Uber receives a linked review. Other design tasks retain their state. | `tests/plans.test.ts` |
| T26 · Ask for a mixed design, DSA and project plan offline | Retain the request for Claude, allow manual routing and preserve existing tasks without inventing sources. | `tests/plans.test.ts` |
| T27 · Plan a 120-minute ride-matching exercise | Two parts, four 30-minute cards, 120 minutes total. No billing or pricing tasks. | `tests/plans.test.ts` |
| T28 · Finish the first part and restart | Resume at card three with saved notes. Exactly one series starts after card four. | `tests/plans.test.ts` |
| T29 · Schedule, move and cancel a round | Only matching work receives a temporary boost. Active work and original priorities survive. | `tests/daily.test.ts` |
| T30 · Reconcile twice after a design review today | One satisfied design slot and no duplicate exercise. | `tests/daily.test.ts` |
| T31 · Feed is unavailable or only unrelated posts exist | Use a relevant unread cached item or leave the slot empty. | `tests/daily.test.ts` |
| T32 · Claude returns an unrelated task or exceeds the card cap | Hold invalid cards for correction. Save no out-of-scope work. | `tests/plans.test.ts` |
| T33 · Only 20 minutes remain before the interview buffer | Choose a fitting relevant exercise and explain deferred work. | `tests/daily.test.ts` |
| T34 · RDS has no saved definition | Keep the label and request clarification without guessing the subject. | `tests/daily.test.ts` |
