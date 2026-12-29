/**
 * Resolves where personal data lives. Precedence:
 *   1. FOCUSQUEUE_DATA_DIR
 *   2. the path written in `.focusqueue-data`
 *   3. `data/` in the project
 * Backups always sit outside the live data directory.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = dirname(fileURLToPath(import.meta.url));

/** @returns {string} */
export function getDataDir() {
  if (process.env.FOCUSQUEUE_DATA_DIR) return resolve(PROJECT_ROOT, process.env.FOCUSQUEUE_DATA_DIR);
  const marker = join(PROJECT_ROOT, '.focusqueue-data');
  if (existsSync(marker)) {
    const value = readFileSync(marker, 'utf8').trim();
    if (value) return resolve(PROJECT_ROOT, value);
  }
  return join(PROJECT_ROOT, 'data');
}

/** @returns {string} */
export function getBackupDir() {
  if (process.env.FOCUSQUEUE_BACKUP_DIR) return resolve(PROJECT_ROOT, process.env.FOCUSQUEUE_BACKUP_DIR);
  const data = getDataDir();
  return data === join(PROJECT_ROOT, 'data')
    ? join(PROJECT_ROOT, 'backups')
    : join(dirname(data), `${basename(data)}-backups`);
}
