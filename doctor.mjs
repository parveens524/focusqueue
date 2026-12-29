#!/usr/bin/env node
/** Checks that FocusQueue can run here. Read-only apart from a probe file. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { getBackupDir, getDataDir, PROJECT_ROOT } from './path-resolver.mjs';

const results = [];
const check = (ok, name, fix = '') => results.push({ status: ok ? 'ok' : 'fail', name, fix });
const note = (name, fix) => results.push({ status: 'note', name, fix });

const [major, minor] = process.versions.node.split('.').map(Number);
const nodeOk = major > 23 || (major === 23 && minor >= 6) || (major === 22 && minor >= 18);
check(nodeOk, `Node ${process.versions.node}`, 'Install Node 22.18 or later, or 23.6 or later');
check(existsSync(join(PROJECT_ROOT, 'node_modules', 'fastify')), 'Dependencies installed', 'Run: npm install');

const dataDir = getDataDir();
for (const [name, dir] of [['Data folder', dataDir], ['Backup folder', getBackupDir()]]) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const probe = join(dir, `.doctor-${process.pid}`);
    writeFileSync(probe, '');
    rmSync(probe);
    check(true, `${name}: ${dir}`);
  } catch (e) { check(false, `${name}: ${dir}`, `Make it writable (${e.code})`); }
}

const file = join(dataDir, 'focusqueue.db');
if (nodeOk && existsSync(file)) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', 'Database is intact', 'Restore a backup: npm run restore -- <name>');
    db.close();
  } catch (e) { check(false, 'Database opens', `Restore a backup: npm run restore -- <name> (${e.message})`); }
} else if (nodeOk) note('No database yet', 'It is created the first time you start the app');

if (!existsSync(join(PROJECT_ROOT, 'web', 'dist', 'index.html'))) note('Interface not built', 'Run: npm run ui');

const port = Number(process.env.FOCUSQUEUE_PORT ?? 4310);
const free = await new Promise((done) => { const s = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => s.close(() => done(true))); });
let running = false;
try { process.kill(Number(readFileSync(join(dataDir, 'server.pid'), 'utf8')), 0); running = true; } catch { /* not running */ }
if (running) note('FocusQueue is already running', '');
else check(free, `Port ${port} is free`, 'Another program uses it. Pass --port or set FOCUSQUEUE_PORT');

if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 2));
else for (const r of results) console.log(`${{ ok: '✓', fail: '✗', note: '·' }[r.status]} ${r.name}${r.fix && r.status !== 'ok' ? `\n    ${r.fix}` : ''}`);
process.exitCode = results.some((r) => r.status === 'fail') ? 1 : 0;
