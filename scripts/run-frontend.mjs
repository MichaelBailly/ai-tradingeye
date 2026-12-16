import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const mode = args[0];
const isE2e = args.includes('--e2e');

if (mode !== 'dev' && mode !== 'build') {
	console.error('Usage: node scripts/run-frontend.mjs <dev|build> [--e2e]');
	process.exit(2);
}

const viteBin = path.resolve(
	process.cwd(),
	'node_modules',
	'.bin',
	process.platform === 'win32' ? 'vite.cmd' : 'vite'
);

const viteArgs = mode === 'dev' ? ['dev', '--port', '1420', '--strictPort'] : ['build'];

const env = { ...process.env, TAURI_DESKTOP: '1' };
if (isE2e) {
	env.VITE_TAURI_E2E = '1';
} else {
	delete env.VITE_TAURI_E2E;
}

const child = spawn(viteBin, viteArgs, {
	stdio: 'inherit',
	env,
	shell: process.platform === 'win32'
});

child.on('exit', (code, signal) => {
	if (signal) {
		process.kill(process.pid, signal);
		return;
	}
	process.exit(code ?? 1);
});
