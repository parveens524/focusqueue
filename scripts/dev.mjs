#!/usr/bin/env node
/** Runs the API with reload and the Vite dev server together. Open http://127.0.0.1:4311 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { PROJECT_ROOT } from '../path-resolver.mjs';

const vite = join(PROJECT_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const children = [['--watch-path=server', 'server/index.ts'], [vite, 'web']]
  .map((args) => spawn(process.execPath, args, { cwd: PROJECT_ROOT, stdio: 'inherit' }));
const stop = () => children.forEach((c) => c.kill('SIGTERM'));
children.forEach((c) => c.on('exit', stop));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
