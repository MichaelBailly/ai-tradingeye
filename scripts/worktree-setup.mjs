import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import {
	collectHostPrerequisites,
	formatPrerequisiteReport,
	readToolchainPins
} from './prerequisites.mjs';

function runStep(cmd, args, cwd) {
	const result = spawnSync(cmd, args, {
		cwd,
		stdio: 'inherit',
		shell: process.platform === 'win32'
	});
	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}

function hasRustup() {
	try {
		execFileSync('rustup', ['--version'], {
			stdio: 'ignore',
			shell: process.platform === 'win32'
		});
		return true;
	} catch {
		return false;
	}
}

export function runWorktreeBootstrap(worktreeRoot) {
	const pins = readToolchainPins(worktreeRoot);

	// 1. Provision pinned Rust toolchain if rustup is installed (never silently install rustup/SDKs).
	if (hasRustup()) {
		console.log(`[worktree-setup] Provisioning Rust ${pins.expectedRust} via rustup...`);
		runStep(
			'rustup',
			[
				'toolchain',
				'install',
				pins.expectedRust,
				'--profile',
				'minimal',
				'--component',
				'rustfmt',
				'--component',
				'clippy'
			],
			worktreeRoot
		);
	}

	// 2. Verify native prerequisites with actionable diagnostics.
	const prereqs = collectHostPrerequisites(worktreeRoot);
	console.log(formatPrerequisiteReport(prereqs));
	if (!prereqs.ok) {
		console.error('[worktree-setup] Missing required native prerequisites; see diagnostics above.');
		process.exit(1);
	}

	// 3. Ensure independent per-worktree node_modules (remove any legacy symlink, no .env copying).
	const nodeModulesPath = path.join(worktreeRoot, 'node_modules');
	try {
		const stat = fs.lstatSync(nodeModulesPath);
		if (stat.isSymbolicLink()) {
			fs.unlinkSync(nodeModulesPath);
			console.log('[worktree-setup] Removed legacy symlinked node_modules for worktree isolation.');
		}
	} catch {
		// node_modules does not exist yet
	}

	if (!fs.existsSync(nodeModulesPath)) {
		console.log(`[worktree-setup] Installing locked npm dependencies (Node ${process.version})...`);
		runStep('npm', ['ci', '--prefer-offline'], worktreeRoot);
	}

	// 4. Sync per-worktree SvelteKit generated files.
	console.log('[worktree-setup] Syncing .svelte-kit...');
	runStep('npm', ['run', 'sync'], worktreeRoot);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	const worktreeRoot = path.resolve(import.meta.dirname, '..');
	runWorktreeBootstrap(worktreeRoot);
}
