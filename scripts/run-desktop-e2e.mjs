import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { resolveRustBuildEnv } from './run-rust.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const binExt = process.platform === 'win32' ? '.cmd' : '';
const tauriBin = path.join(repoRoot, 'node_modules', '.bin', `tauri${binExt}`);
const wdioBin = path.join(repoRoot, 'node_modules', '.bin', `wdio${binExt}`);

function runOrExit(cmd, args, env = process.env) {
	const result = spawnSync(cmd, args, {
		cwd: repoRoot,
		stdio: 'inherit',
		env,
		shell: process.platform === 'win32'
	});
	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}

function hasXvfb() {
	try {
		execFileSync('which', ['xvfb-run'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

const skipBuild = process.argv.includes('--skip-build');

if (!skipBuild) {
	console.log('[e2e:desktop] Building dedicated E2E desktop binary (feature: e2e)...');
	const { env: rustEnv } = resolveRustBuildEnv(process.env);
	runOrExit(
		tauriBin,
		[
			'build',
			'--debug',
			'--no-bundle',
			'--features',
			'e2e',
			'--config',
			'src-tauri/tauri.e2e.conf.json'
		],
		rustEnv
	);
}

const needsXvfb = process.platform === 'linux' && !process.env.DISPLAY;

if (needsXvfb) {
	if (!hasXvfb()) {
		console.error(
			'[e2e:desktop] DISPLAY is unset and xvfb-run is missing. Install xvfb and xauth (e.g. sudo apt-get install -y xvfb xauth).'
		);
		process.exit(1);
	}
	console.log('[e2e:desktop] Running embedded WDIO suite under xvfb-run...');
	runOrExit('xvfb-run', ['-a', wdioBin, 'run', 'wdio.conf.mjs']);
} else {
	console.log('[e2e:desktop] Running embedded WDIO suite...');
	runOrExit(wdioBin, ['run', 'wdio.conf.mjs']);
}
