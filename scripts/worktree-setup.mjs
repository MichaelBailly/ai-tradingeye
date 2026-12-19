import { execFileSync } from 'node:child_process';
import { lstatSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
const cwd = resolve(import.meta.dirname, '..');
const modules = resolve(cwd, 'node_modules');
if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(modules);
execFileSync('bun', ['install', '--frozen-lockfile'], { cwd, stdio: 'inherit' });
execFileSync('bun', ['run', 'sync'], { cwd, stdio: 'inherit' });
