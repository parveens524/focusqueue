/** Consistent SQLite backups, kept outside the live data directory, and validated restore. */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError, Ctx } from './context.ts';
import { SCHEMA_VERSION } from './db.ts';

const NAME = /^focusqueue-[\w-]+\.db$/;

function dir(ctx: Ctx): string {
  if (!ctx.backupDir) throw new AppError(500, 'no_backup_dir', 'No backup directory is configured');
  if (!existsSync(ctx.backupDir)) mkdirSync(ctx.backupDir, { recursive: true, mode: 0o700 });
  return ctx.backupDir;
}

function write(ctx: Ctx, name: string): string {
  const file = join(dir(ctx), name);
  const temp = `${file}.tmp`;
  rmSync(temp, { force: true });
  ctx.db.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`);
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  return name;
}

const stamp = (ctx: Ctx) => new Date(ctx.now()).toISOString().replace(/[:.]/g, '-').slice(0, 19);

/** Never reuses a name: a restore must not overwrite the very file it is reading. */
export function manualBackup(ctx: Ctx, kind = 'manual'): string {
  const base = `focusqueue-${kind}-${stamp(ctx)}`;
  let name = `${base}.db`;
  for (let n = 2; existsSync(join(dir(ctx), name)); n++) name = `${base}-${n}.db`;
  return write(ctx, name);
}

/** Once per local day. Only daily copies rotate; manual and pre-restore copies stay. */
export function dailyBackup(ctx: Ctx): string | null {
  const { daily, keep } = ctx.settings.backup;
  if (!daily || !ctx.backupDir) return null;
  const name = `focusqueue-daily-${ctx.today()}.db`;
  if (existsSync(join(dir(ctx), name))) return null;
  write(ctx, name);
  const old = readdirSync(dir(ctx)).filter((f) => /^focusqueue-daily-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse().slice(Math.max(1, keep));
  for (const f of old) rmSync(join(dir(ctx), f));
  return name;
}

export const listBackups = (ctx: Ctx) => (ctx.backupDir ? readdirSync(dir(ctx)).filter((f) => NAME.test(f)) : [])
  .map((name) => { const s = statSync(join(dir(ctx), name)); return { name, size: s.size, createdAt: s.mtimeMs }; })
  .sort((a, b) => b.createdAt - a.createdAt);

function validate(file: string): void {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const ok = (db.prepare('PRAGMA integrity_check').get() as Record<string, unknown>).integrity_check === 'ok';
    const version = Number((db.prepare('PRAGMA user_version').get() as Record<string, unknown>).user_version);
    const focus = db.prepare('SELECT count(*) n FROM focus').get() as { n: number };
    db.prepare('SELECT id, status, due_at FROM task LIMIT 1').get();
    if (!ok || focus.n !== 1) throw new Error('failed the integrity check');
    if (version < 1 || version > SCHEMA_VERSION) throw new Error(`uses schema version ${version}`);
  } catch (err) {
    throw new AppError(422, 'bad_backup', `This is not a usable FocusQueue backup: ${err instanceof Error ? err.message : 'unknown error'}`);
  } finally {
    db?.close();
  }
}

/** Validates first, saves the current state second, and only then replaces it. */
export function restore(ctx: Ctx, file: string): { safety: string } {
  if (!existsSync(file)) throw new AppError(404, 'backup_not_found', 'Backup not found');
  validate(file);
  const safety = manualBackup(ctx, 'pre-restore');
  const live = ctx.db.file;
  ctx.db.close();
  try {
    for (const suffix of ['-wal', '-shm']) rmSync(live + suffix, { force: true });
    copyFileSync(file, `${live}.restoring`);
    renameSync(`${live}.restoring`, live);
  } finally {
    ctx.db.open();
  }
  return { safety };
}

export function restoreByName(ctx: Ctx, name: string): { safety: string } {
  if (!NAME.test(name) || basename(name) !== name) throw new AppError(422, 'bad_name', 'Unknown backup name');
  return restore(ctx, join(dir(ctx), name));
}
