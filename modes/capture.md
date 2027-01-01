# Mode: capture

Save one task.

1. Run `node fq.mjs capture "<the user's words>" --json`. Keep their wording. The parser understands phrases like “high priority”, “by Friday 5pm”, “for 20 minutes” and category names or `#category`.
2. Act on `kind`:
   - `task`: report the title and what was understood.
   - `confirm`: ask the listed questions, then capture again with the answers in the text.
   - `duplicate`: say which open task matches. Add nothing.
     Then offer steps with `modes/steps.md`. If the user gave steps, add them with `node fq.mjs steps <id> "<step>" "<step>"`. Use their steps and links as written. Put `Start: ` before a step that gets them going and `Finish: ` before one that wraps up.
   - `planning`: continue with `modes/plan.md` and the returned `captureId`.
   - `routine` or `command`: ask the user to confirm it in the app.
