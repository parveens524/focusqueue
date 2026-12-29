---
name: focusqueue
description: "Personal task manager in this repository. Use when the user wants to save a task, break a goal into cards, ask what to work on now, finish or postpone the current task, practice a due review, see their daily record, or prepare for an interview."
arguments: mode
user-invocable: true
argument-hint: "[capture | plan | focus | review | daily | interview | reading]"
---

# FocusQueue router

Find the project root: walk up from this file to the first folder that has both `AGENTS.md` and `fq.mjs`. Run every command there.

1. Read `modes/_shared.md`, and `modes/_custom.md` if it exists.
2. Choose the mode:

| Input | Mode |
|---|---|
| no input, "what now", start, done, later, skip | `focus` |
| `capture`, or one concrete task | `capture` |
| `plan`, or a goal | `plan` |
| `review`, or "quiz me" | `review` |
| `daily`, "today", "what did I do" | `daily` |
| `interview` | `interview` |
| `reading` | `reading` |

3. Read `modes/<mode>.md` and follow it.

If `node_modules` is missing, run `node doctor.mjs` and give the user its advice.
