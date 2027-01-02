# Data Contract

Which files belong to you, and which belong to the project.

## User layer

Never committed, and never overwritten by a project change.

| File | Purpose |
|------|---------|
| `data/focusqueue.db` (`-wal`, `-shm`) | Tasks, plans, reviews, routines, interviews, history and settings |
| `data/server.pid` | Marks a running server, so a restore cannot replace data in use |
| `backups/*.db` | Daily, manual and pre-restore copies |
| `.env` | API key and local overrides |
| `.focusqueue-data` | Optional: one line with a different data folder |
| `modes/_custom.md` | Your own rules for the agent. Copy `modes/_custom.template.md` |
| `exports/` | A place for exported records |

`FOCUSQUEUE_DATA_DIR` and `FOCUSQUEUE_BACKUP_DIR` override the folders. With a custom data folder, backups go beside it in `<folder>-backups`.

## System layer

Everything else: `server/`, `web/`, `templates/`, `tests/`, `docs/`, `scripts/`, `modes/` (except `_custom.md`), `.claude/skills/`, `.agents/`, `*.mjs`, `AGENTS.md`, `CLAUDE.md`, `README.md`.

## Rules

1. Agents and scripts change tasks through `fq.mjs` or the HTTP API, never by writing to the database.
2. A schema change adds a migration in `server/db.ts` and raises `SCHEMA_VERSION`. It never drops user data.
3. Nothing in the user layer leaves this computer, except the planning payload that Settings > General describes, and only while that is on.
