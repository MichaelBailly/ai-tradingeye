import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * @typedef {{
 *   platform: string;
 *   expectedNode: string;
 *   actualNode: string | null;
 *   expectedNpm: string;
 *   actualNpm: string | null;
 *   expectedRust: string;
 *   actualRust: string | null;
 *   hasRustup: boolean;
 *   hasRustfmt: boolean;
 *   hasClippy: boolean;
 *   linuxPkgConfig?: boolean;
 *   linuxWebkit?: string | null;
 *   linuxGtk?: string | null;
 *   linuxCc?: boolean;
 *   linuxXvfb?: boolean;
 *   macosXcodeClt?: boolean;
 *   windowsMsvc?: boolean;
 * }} PrerequisiteSnapshot
 *
 * @typedef {{
 *   name: string;
 *   status: 'ok' | 'warn' | 'error';
 *   message: string;
 *   hint?: string;
 * }} PrerequisiteCheck
 *
 * @typedef {{
 *   ok: boolean;
 *   checks: PrerequisiteCheck[];
 * }} PrerequisiteResult
 */

/**
 * @param {string} cmd
 * @param {string[]} [args]
 * @returns {string | null}
 */
function runProbe(cmd, args = []) {
	try {
		return execFileSync(cmd, args, {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
			shell: process.platform === 'win32'
		}).trim();
	} catch {
		return null;
	}
}

/**
 * @param {string | null | undefined} version
 * @returns {string | null}
 */
function majorMinor(version) {
	if (!version) return null;
	const parts = version.replace(/^v/, '').split('.');
	return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : null;
}

/**
 * @param {string} repoRoot
 * @returns {{ expectedNode: string; expectedNpm: string; expectedRust: string }}
 */
export function readToolchainPins(repoRoot) {
	const nvmrcPath = path.join(repoRoot, '.nvmrc');
	const expectedNode = fs.existsSync(nvmrcPath)
		? fs.readFileSync(nvmrcPath, 'utf8').trim().replace(/^v/, '')
		: '26.15.0';

	const pkgPath = path.join(repoRoot, 'package.json');
	let expectedNpm = '11.21.3';
	if (fs.existsSync(pkgPath)) {
		const pkg = /** @type {{ packageManager?: string }} */ (
			JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
		);
		const pm = typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
		const match = pm.match(/^npm@(.+)$/);
		if (match) expectedNpm = match[1];
	}

	const rustToolchainPath = path.join(repoRoot, 'rust-toolchain.toml');
	let expectedRust = '1.100.1';
	if (fs.existsSync(rustToolchainPath)) {
		const toml = fs.readFileSync(rustToolchainPath, 'utf8');
		const match = toml.match(/channel\s*=\s*"([^"]+)"/);
		if (match) expectedRust = match[1];
	}

	return { expectedNode, expectedNpm, expectedRust };
}

/**
 * @param {PrerequisiteSnapshot} snapshot
 * @returns {PrerequisiteResult}
 */
export function evaluatePrerequisites(snapshot) {
	/** @type {PrerequisiteCheck[]} */
	const checks = [];
	/**
	 * @param {string} name
	 * @param {'ok' | 'warn' | 'error'} status
	 * @param {string} message
	 * @param {string} [hint]
	 */
	const push = (name, status, message, hint) => {
		checks.push(hint ? { name, status, message, hint } : { name, status, message });
	};

	if (snapshot.actualNode === snapshot.expectedNode) {
		push('node', 'ok', `Node ${snapshot.actualNode} matches pinned .nvmrc`);
	} else {
		push(
			'node',
			'error',
			`Node ${snapshot.actualNode ?? 'missing'} does not match pinned ${snapshot.expectedNode}`,
			`Install/select Node ${snapshot.expectedNode} (e.g. nvm install ${snapshot.expectedNode} && nvm use ${snapshot.expectedNode}).`
		);
	}

	if (snapshot.actualNpm === snapshot.expectedNpm) {
		push('npm', 'ok', `npm ${snapshot.actualNpm} matches pinned packageManager`);
	} else {
		push(
			'npm',
			'error',
			`npm ${snapshot.actualNpm ?? 'missing'} does not match pinned ${snapshot.expectedNpm}`,
			`Use npm ${snapshot.expectedNpm} bundled with Node ${snapshot.expectedNode}.`
		);
	}

	if (!snapshot.actualRust) {
		push(
			'rust',
			'error',
			'Rust toolchain (rustc/cargo) is not installed',
			`Install rustup (https://rustup.rs) and provision pinned Rust ${snapshot.expectedRust} with components rustfmt and clippy.`
		);
	} else if (snapshot.actualRust === snapshot.expectedRust) {
		push('rust', 'ok', `Rust ${snapshot.actualRust} matches rust-toolchain.toml`);
	} else if (majorMinor(snapshot.actualRust) === majorMinor(snapshot.expectedRust)) {
		push(
			'rust',
			'warn',
			`Rust ${snapshot.actualRust} differs in patch version from pinned ${snapshot.expectedRust}`,
			`Install rustup to use exact channel ${snapshot.expectedRust} from rust-toolchain.toml.`
		);
	} else {
		push(
			'rust',
			'error',
			`Rust ${snapshot.actualRust} does not match pinned ${snapshot.expectedRust}`,
			`Run: rustup toolchain install ${snapshot.expectedRust} --profile minimal --component rustfmt --component clippy`
		);
	}

	if (snapshot.hasRustup) {
		push('rustup', 'ok', 'rustup is available');
	} else {
		push(
			'rustup',
			snapshot.actualRust ? 'warn' : 'error',
			'rustup is not installed (using system Rust if available)',
			'Install rustup from https://rustup.rs so rust-toolchain.toml can be provisioned automatically.'
		);
	}

	if (snapshot.hasRustfmt) {
		push('rustfmt', 'ok', 'rustfmt is available');
	} else {
		push(
			'rustfmt',
			'error',
			'rustfmt is missing',
			'Install rustfmt (rustup component add rustfmt or OS package).'
		);
	}

	if (snapshot.hasClippy) {
		push('clippy', 'ok', 'clippy is available');
	} else {
		push(
			'clippy',
			'error',
			'clippy is missing',
			'Install clippy (rustup component add clippy or OS package).'
		);
	}

	if (snapshot.platform === 'linux') {
		const linuxHint =
			'Ubuntu 22.04+: sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config';
		if (snapshot.linuxPkgConfig) {
			push('pkg-config', 'ok', 'pkg-config is available');
		} else {
			push('pkg-config', 'error', 'pkg-config is missing', linuxHint);
		}
		if (snapshot.linuxCc) {
			push('c-compiler', 'ok', 'C compiler toolchain is available');
		} else {
			push('c-compiler', 'error', 'C compiler (cc/gcc) is missing', linuxHint);
		}
		if (snapshot.linuxWebkit) {
			push('webkit2gtk-4.1', 'ok', `webkit2gtk-4.1 (${snapshot.linuxWebkit}) found`);
		} else {
			push('webkit2gtk-4.1', 'error', 'webkit2gtk-4.1 development library is missing', linuxHint);
		}
		if (snapshot.linuxGtk) {
			push('gtk+-3.0', 'ok', `gtk+-3.0 (${snapshot.linuxGtk}) found`);
		} else {
			push('gtk+-3.0', 'error', 'gtk+-3.0 development library is missing', linuxHint);
		}
		if (snapshot.linuxXvfb) {
			push('xvfb', 'ok', 'xvfb-run is available for headless desktop E2E');
		} else {
			push(
				'xvfb',
				'warn',
				'xvfb-run is not installed (needed for headless Linux desktop E2E)',
				'Ubuntu 22.04+: sudo apt-get install -y xvfb xauth'
			);
		}
	} else if (snapshot.platform === 'darwin') {
		if (snapshot.macosXcodeClt) {
			push('xcode-clt', 'ok', 'Xcode Command Line Tools are installed');
		} else {
			push(
				'xcode-clt',
				'error',
				'Xcode Command Line Tools are missing',
				'Run: xcode-select --install'
			);
		}
	} else if (snapshot.platform === 'win32') {
		if (snapshot.windowsMsvc) {
			push('msvc', 'ok', 'Visual Studio C++ Build Tools detected');
		} else {
			push(
				'msvc',
				'error',
				'Visual Studio C++ Build Tools (cl.exe / MSVC) were not detected on PATH',
				'Install Visual Studio Build Tools with "Desktop development with C++" and Windows SDK, plus Rust target x86_64-pc-windows-msvc.'
			);
		}
	}

	return {
		ok: checks.every((check) => check.status !== 'error'),
		checks
	};
}

/**
 * @param {string} repoRoot
 * @returns {PrerequisiteResult}
 */
export function collectHostPrerequisites(repoRoot) {
	const pins = readToolchainPins(repoRoot);
	const actualNode = process.versions.node;
	const actualNpm = runProbe('npm', ['-v']);
	const rustcRaw = runProbe('rustc', ['--version']);
	const rustMatch = rustcRaw?.match(/rustc\s+(\d+\.\d+\.\d+)/);
	const actualRust = rustMatch ? rustMatch[1] : null;
	const hasRustup = runProbe('rustup', ['--version']) !== null;
	const hasRustfmt = runProbe('cargo', ['fmt', '--version']) !== null;
	const hasClippy = runProbe('cargo', ['clippy', '--version']) !== null;

	/** @type {PrerequisiteSnapshot} */
	const snapshot = {
		platform: process.platform,
		...pins,
		actualNode,
		actualNpm,
		actualRust,
		hasRustup,
		hasRustfmt,
		hasClippy
	};

	if (process.platform === 'linux') {
		snapshot.linuxPkgConfig = runProbe('pkg-config', ['--version']) !== null;
		snapshot.linuxWebkit = runProbe('pkg-config', ['--modversion', 'webkit2gtk-4.1']);
		snapshot.linuxGtk = runProbe('pkg-config', ['--modversion', 'gtk+-3.0']);
		snapshot.linuxCc = runProbe('cc', ['--version']) !== null;
		snapshot.linuxXvfb = runProbe('which', ['xvfb-run']) !== null;
	} else if (process.platform === 'darwin') {
		snapshot.macosXcodeClt = runProbe('xcode-select', ['-p']) !== null;
	} else if (process.platform === 'win32') {
		snapshot.windowsMsvc =
			runProbe('where', ['cl.exe']) !== null ||
			fs.existsSync('C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe');
	}

	return evaluatePrerequisites(snapshot);
}

/**
 * @param {PrerequisiteResult} result
 * @returns {string}
 */
export function formatPrerequisiteReport(result) {
	const lines = [];
	for (const check of result.checks) {
		const tag = check.status === 'ok' ? '[OK]' : check.status === 'warn' ? '[WARN]' : '[FAIL]';
		lines.push(`${tag} ${check.name}: ${check.message}`);
		if (check.hint) {
			lines.push(`       -> ${check.hint}`);
		}
	}
	return lines.join('\n');
}
