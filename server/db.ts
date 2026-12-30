import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SCHEMA_VERSION = 2;

/**
 * Task status is only open | done | canceled | missed. Ready, waiting and
 * blocked are derived in selection.ts; "current" is derived from the focus row.
 * A shelved task is open but stays in its category until it is pulled into the queue.
 */
const SCHEMA = `
CREATE TABLE area (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  default_priority TEXT CHECK (default_priority IN ('urgent','high','normal','low')),
  paused INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
  follow TEXT, position INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE category (
  id INTEGER PRIMARY KEY, area_id INTEGER NOT NULL REFERENCES area(id), name TEXT NOT NULL COLLATE NOCASE,
  default_priority TEXT CHECK (default_priority IN ('urgent','high','normal','low')),
  paused INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
  override_priority TEXT CHECK (override_priority IN ('urgent','high','normal','low')),
  override_expires_at INTEGER, follow TEXT,
  CHECK ((override_priority IS NULL) = (override_expires_at IS NULL)),
  UNIQUE (area_id, name)
) STRICT;
CREATE TABLE goal (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, input TEXT, brief TEXT NOT NULL DEFAULT '{}',
  budget_minutes INTEGER, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE capture (
  id INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, input TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'saved', goal_id INTEGER REFERENCES goal(id),
  draft TEXT, source TEXT, receipt TEXT, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE scenario (
  id INTEGER PRIMARY KEY, goal_id INTEGER NOT NULL REFERENCES goal(id), key TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1, title TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]',
  estimate INTEGER NOT NULL, reason TEXT, source_type TEXT NOT NULL DEFAULT 'suggestion', source_url TEXT,
  review_prompt TEXT, UNIQUE (goal_id, key, attempt)
) STRICT;
CREATE TABLE routine (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES category(id),
  days TEXT NOT NULL, start_time TEXT NOT NULL, duration INTEGER, deadline_time TEXT,
  start_date TEXT NOT NULL, end_date TEXT, zone TEXT NOT NULL,
  missed_policy TEXT NOT NULL DEFAULT 'expire' CHECK (missed_policy IN ('expire','carry')),
  active INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE followup_plan (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES task(id), scenario_id INTEGER REFERENCES scenario(id),
  mode TEXT NOT NULL CHECK (mode IN ('series','one')), gaps TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0,
  zone TEXT NOT NULL, prompt TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','completed','stopped'))
) STRICT;
CREATE TABLE task (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', done_when TEXT NOT NULL DEFAULT '',
  category_id INTEGER NOT NULL REFERENCES category(id), goal_id INTEGER REFERENCES goal(id),
  kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('task','review','followup')),
  batch_at INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0,
  priority TEXT CHECK (priority IN ('urgent','high','normal','low')), estimate INTEGER CHECK (estimate > 0),
  available_at INTEGER, due_at INTEGER, soft_due INTEGER NOT NULL DEFAULT 0, snooze_until INTEGER, block_reason TEXT,
  routine_id INTEGER REFERENCES routine(id), scheduled_date TEXT,
  scenario_id INTEGER REFERENCES scenario(id), part_index INTEGER, part_title TEXT, card_index INTEGER,
  plan_id INTEGER REFERENCES followup_plan(id), round INTEGER,
  tags TEXT NOT NULL DEFAULT '[]', checklist TEXT NOT NULL DEFAULT '[]', relevance TEXT, source_url TEXT,
  notes TEXT NOT NULL DEFAULT '', artifact TEXT NOT NULL DEFAULT '', follow TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','canceled','missed')),
  revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, closed_at INTEGER,
  shelved INTEGER NOT NULL DEFAULT 0 CHECK (shelved IN (0, 1)),
  UNIQUE (routine_id, scheduled_date), UNIQUE (scenario_id, part_index, card_index)
) STRICT;
CREATE INDEX task_open ON task(status, category_id);
CREATE INDEX task_goal ON task(goal_id);
CREATE UNIQUE INDEX one_open_successor ON task(plan_id) WHERE plan_id IS NOT NULL AND status = 'open';
CREATE TABLE dependency (
  task_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  prereq_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, prereq_id), CHECK (task_id <> prereq_id)
) STRICT;
CREATE INDEX dependency_prereq ON dependency(prereq_id);
CREATE TABLE focus (
  id INTEGER PRIMARY KEY CHECK (id = 1), current_id INTEGER REFERENCES task(id), pin_id INTEGER REFERENCES task(id),
  scope TEXT NOT NULL DEFAULT '{}', selection TEXT, max_minutes INTEGER, show_unestimated INTEGER NOT NULL DEFAULT 0,
  skipped_id INTEGER, suspended INTEGER NOT NULL DEFAULT 0, reason TEXT, notice TEXT,
  revision INTEGER NOT NULL DEFAULT 1
) STRICT;
INSERT INTO focus (id) VALUES (1);
CREATE TABLE session (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES task(id), start_at INTEGER NOT NULL, end_at INTEGER
) STRICT;
CREATE UNIQUE INDEX one_open_session ON session((1)) WHERE end_at IS NULL;
CREATE INDEX session_time ON session(start_at, end_at);
CREATE TABLE event (
  id INTEGER PRIMARY KEY, command_id TEXT, position INTEGER NOT NULL DEFAULT 0,
  task_id INTEGER REFERENCES task(id), action TEXT NOT NULL, at INTEGER NOT NULL,
  local_date TEXT NOT NULL, zone TEXT NOT NULL, snapshot TEXT NOT NULL DEFAULT '{}',
  reversed_by INTEGER REFERENCES event(id), UNIQUE (command_id, position)
) STRICT;
CREATE INDEX event_date ON event(local_date, action);
CREATE INDEX event_task ON event(task_id);
CREATE TABLE attempt (
  id INTEGER PRIMARY KEY, plan_id INTEGER NOT NULL REFERENCES followup_plan(id), task_id INTEGER NOT NULL REFERENCES task(id),
  round INTEGER NOT NULL, due_at INTEGER, at INTEGER NOT NULL, local_date TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('recalled','helped','failed')), notes TEXT NOT NULL DEFAULT '',
  event_id INTEGER REFERENCES event(id), reversed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE command (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE interview (
  id INTEGER PRIMARY KEY, company TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', round TEXT NOT NULL DEFAULT '',
  start_at INTEGER, zone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('tentative','confirmed','canceled','done')),
  competencies TEXT NOT NULL DEFAULT '[]', exclusions TEXT NOT NULL DEFAULT '[]', weak_topics TEXT NOT NULL DEFAULT '[]',
  goal_ids TEXT NOT NULL DEFAULT '[]', prep_minutes INTEGER, job_description TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE daily_slot (
  local_date TEXT NOT NULL, target TEXT NOT NULL, task_id INTEGER REFERENCES task(id),
  status TEXT NOT NULL, reason TEXT, PRIMARY KEY (local_date, target)
) STRICT;
CREATE TABLE article (
  id INTEGER PRIMARY KEY, publisher TEXT NOT NULL, title TEXT NOT NULL, norm_title TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
  published_at INTEGER, fetched_at INTEGER NOT NULL, topics TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'unread' CHECK (state IN ('unread','read','dismissed'))
) STRICT;
CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;

/** Steps from each version to the next. The copy of the old file is made before any of them runs. */
const MIGRATIONS: Record<number, string> = {
  1: 'ALTER TABLE task ADD COLUMN shelved INTEGER NOT NULL DEFAULT 0 CHECK (shelved IN (0, 1))',
};

export type Row = Record<string, any>;

/** Thin wrapper: statement cache, nested-safe write transactions, reopenable for restore. */
export class Store {
  readonly file: string;
  private backupDir: string | null;
  private db!: DatabaseSync;
  private cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private depth = 0;

  constructor(file: string, backupDir: string | null = null) {
    this.file = file;
    this.backupDir = backupDir;
    this.open();
  }

  open(): void {
    if (this.file !== ':memory:') {
      const dir = dirname(this.file);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    if (this.file !== ':memory:') chmodSync(this.file, 0o600);
    const version = this.version();
    if (version > SCHEMA_VERSION) {
      this.db.close();
      throw new Error(`Database schema v${version} is newer than this app (v${SCHEMA_VERSION}). Update FocusQueue first.`);
    }
    if (version === SCHEMA_VERSION) return;
    if (version > 0) this.saveBeforeUpgrade(version);
    this.tx(() => {
      // Another process may have upgraded the file since it was opened.
      const from = this.version();
      if (from === 0) this.db.exec(SCHEMA);
      else for (let v = from; v < SCHEMA_VERSION; v++) this.db.exec(MIGRATIONS[v]!);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }

  private saveBeforeUpgrade(version: number): void {
    if (!this.backupDir) return;
    mkdirSync(this.backupDir, { recursive: true, mode: 0o700 });
    const copy = join(this.backupDir, `focusqueue-pre-upgrade-v${version}-${Date.now()}.db`);
    this.db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    chmodSync(copy, 0o600);
  }

  close(): void {
    this.cache.clear();
    this.db.close();
  }

  version(): number {
    return Number((this.db.prepare('PRAGMA user_version').get() as Row).user_version);
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  private stmt(sql: string) {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.stmt(sql).get(...args) as T | undefined;
  }

  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.stmt(sql).all(...args) as T[];
  }

  run(sql: string, ...args: SQLInputValue[]): { id: number; changes: number } {
    const r = this.stmt(sql).run(...args);
    return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
  }

  insert(table: string, row: Record<string, SQLInputValue>): number {
    const keys = Object.keys(row);
    return this.run(
      `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      ...Object.values(row),
    ).id;
  }

  /** Column names come from code, never from request bodies. */
  update(table: string, id: number, row: Record<string, SQLInputValue>): void {
    const keys = Object.keys(row);
    if (!keys.length) return;
    this.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(row), id);
  }

  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth--;
    }
  }
}
