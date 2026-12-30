import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getBackupDir, getDataDir, PROJECT_ROOT } from '../path-resolver.mjs';
import { buildApp, startScheduler } from './app.ts';
import { Ctx } from './context.ts';
import { Store } from './db.ts';

const envFile = join(PROJECT_ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const args = process.argv.slice(2);
const flag = args.findIndex((a) => a === '--port' || a.startsWith('--port='));
const port = Number(flag < 0 ? process.env.FOCUSQUEUE_PORT ?? 4310 : args[flag]!.split('=')[1] ?? args[flag + 1]);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('--port needs a number between 1 and 65535');
  process.exit(1);
}

const dataDir = getDataDir();
const ctx = new Ctx(new Store(join(dataDir, 'focusqueue.db'), getBackupDir()), { backupDir: getBackupDir() });
const webDir = join(PROJECT_ROOT, 'web', 'dist');
// The Vite dev server proxies here with its own Host header.
const app = buildApp(ctx, { webDir, allowedPorts: () => [port, 4311] });

try {
  await app.listen({ host: '127.0.0.1', port });
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') console.error(`Port ${port} is in use. FocusQueue may already be running, or choose another with --port.`);
  else console.error(err);
  process.exit(1);
}

const pidFile = join(dataDir, 'server.pid');
writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
const stopScheduler = startScheduler(ctx);

const url = `http://127.0.0.1:${port}`;
console.log(`FocusQueue is running at ${url}`);
if (!existsSync(webDir)) console.log('The interface is not built yet. Run: npm run build');
if (args.includes('--open')) {
  const [cmd, ...rest] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', url] : ['xdg-open', url];
  spawn(cmd!, rest, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    stopScheduler();
    await app.close();
    ctx.db.close();
    if (existsSync(pidFile) && readFileSync(pidFile, 'utf8') === String(process.pid)) rmSync(pidFile);
    process.exit(0);
  });
}
