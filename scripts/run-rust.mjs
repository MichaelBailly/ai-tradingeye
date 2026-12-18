import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const defaultRepoRoot = path.resolve(import.meta.dirname, '..');

/**
 * Probe whether `sccache` is installed and executable on PATH.
 *
 * @param {(cmd: string, args: string[]) => boolean} [probe]
 * @returns {boolean}
 */
export function hasSccache(probe = defaultProbe) {
	return probe('sccache', ['--version']);
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @returns {boolean}
 */
function defaultProbe(cmd, args) {
	try {
		execFileSync(cmd, args, {
			stdio: 'ignore',
			shell: process.platform === 'win32'
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * Build the child environment for Rust/Tauri commands, enabling `sccache`
 * automatically when it is installed and `RUSTC_WRAPPER` is not already set.
 *
 * Explicit `RUSTC_WRAPPER` values (including `""` to opt out) are preserved
 * without modification. When `sccache` is auto-enabled, `CARGO_INCREMENTAL`
 * defaults to `"0"` (unless already set) because sccache cannot cache
 * incremental rustc artifacts.
 *
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @param {{ hasSccache?: boolean; probe?: (cmd: string, args: string[]) => boolean }} [options]
 * @returns {{ env: NodeJS.ProcessEnv; usingSccache: boolean; source: 'explicit' | 'detected' | 'unavailable' }}
 */
export function resolveRustBuildEnv(baseEnv = process.env, options = {}) {
	const env = { ...baseEnv };

	if (baseEnv.RUSTC_WRAPPER !== undefined) {
		return { env, usingSccache: false, source: 'explicit' };
	}

	const sccacheAvailable =
		options.hasSccache !== undefined ? options.hasSccache : hasSccache(options.probe);

	if (!sccacheAvailable) {
		return { env, usingSccache: false, source: 'unavailable' };
	}

	env.RUSTC_WRAPPER = 'sccache';
	if (baseEnv.CARGO_INCREMENTAL === undefined) {
		env.CARGO_INCREMENTAL = '0';
	}

	return { env, usingSccache: true, source: 'detected' };
}

/**
 * Resolve the executable and spawn options for a supported Rust/Tauri tool.
 *
 * @param {string | undefined} tool
 * @param {string[]} args
 * @param {{ repoRoot?: string; platform?: NodeJS.Platform }} [options]
 * @returns {{ command: string; args: string[]; shell: boolean }}
 */
export function resolveRustCommand(tool, args, options = {}) {
	const repoRoot = options.repoRoot ?? defaultRepoRoot;
	const platform = options.platform ?? process.platform;

	if (tool === 'cargo') {
		return { command: 'cargo', args, shell: false };
	}

	if (tool === 'tauri') {
		const binName = platform === 'win32' ? 'tauri.cmd' : 'tauri';
		return {
			command: path.join(repoRoot, 'node_modules', '.bin', binName),
			args,
			shell: platform === 'win32'
		};
	}

	throw new Error('Usage: node scripts/run-rust.mjs <cargo|tauri> [args...]');
}

function main() {
	const [tool, ...args] = process.argv.slice(2);
	const { command, args: commandArgs, shell } = resolveRustCommand(tool, args);
	const { env } = resolveRustBuildEnv(process.env);

	const result = spawnSync(command, commandArgs, {
		cwd: defaultRepoRoot,
		stdio: 'inherit',
		env,
		shell
	});

	if (result.error) {
		throw result.error;
	}
	if (result.signal) {
		process.kill(process.pid, result.signal);
		return;
	}
	process.exit(result.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main();
}
