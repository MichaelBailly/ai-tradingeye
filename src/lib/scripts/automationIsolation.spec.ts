import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../../..');

describe('desktop automation isolation', () => {
	it('excludes global Tauri exposure and WDIO capabilities from ordinary tauri.conf.json', () => {
		const raw = fs.readFileSync(path.join(repoRoot, 'src-tauri', 'tauri.conf.json'), 'utf8');
		const config = JSON.parse(raw) as {
			app: {
				withGlobalTauri: boolean;
				security: { capabilities: unknown[] };
			};
			build: {
				beforeDevCommand: string;
				beforeBuildCommand: string;
			};
		};

		expect(config.app.withGlobalTauri).toBe(false);
		expect(config.app.security.capabilities).toEqual(['default']);
		expect(raw).not.toContain('wdio');
		// Non-recursive frontend hooks
		expect(config.build.beforeDevCommand).toBe('npm run dev:frontend');
		expect(config.build.beforeBuildCommand).toBe('npm run build:frontend');
	});

	it('gates Rust WDIO plugins strictly behind the optional e2e feature in Cargo.toml', () => {
		const cargoToml = fs.readFileSync(path.join(repoRoot, 'src-tauri', 'Cargo.toml'), 'utf8');

		expect(cargoToml).toMatch(/tauri-plugin-wdio\s*=\s*\{[^}]*optional\s*=\s*true/);
		expect(cargoToml).toMatch(/tauri-plugin-wdio-webdriver\s*=\s*\{[^}]*optional\s*=\s*true/);
		expect(cargoToml).toMatch(/default\s*=\s*\[\s*\]/);
		expect(cargoToml).toMatch(
			/e2e\s*=\s*\[\s*"dep:tauri-plugin-wdio"\s*,\s*"dep:tauri-plugin-wdio-webdriver"\s*\]/
		);
	});

	it('enables global Tauri and WDIO capabilities only in tauri.e2e.conf.json', () => {
		const raw = fs.readFileSync(path.join(repoRoot, 'src-tauri', 'tauri.e2e.conf.json'), 'utf8');
		const config = JSON.parse(raw) as {
			app: {
				withGlobalTauri: boolean;
				security: { capabilities: unknown[] };
			};
			bundle: { active: boolean };
		};

		expect(config.app.withGlobalTauri).toBe(true);
		expect(config.bundle.active).toBe(false);
		expect(raw).toContain('wdio:default');
		expect(raw).toContain('wdio-webdriver:default');
	});

	it('excludes E2E write-gate IPC commands from ordinary non-e2e Rust handler registration', () => {
		const libRs = fs.readFileSync(path.join(repoRoot, 'src-tauri', 'src', 'lib.rs'), 'utf8');
		const nonE2eMatch = libRs.match(
			/#\[cfg\(not\(feature = "e2e"\)\)\][\s\S]*?#\[cfg\(feature = "e2e"\)\]/
		);
		expect(nonE2eMatch).not.toBeNull();
		expect(nonE2eMatch![0]).not.toContain('e2e_set_hold_writes');
		expect(nonE2eMatch![0]).not.toContain('e2e_set_fail_next_write');
		expect(nonE2eMatch![0]).not.toContain('e2e_get_write_gate_status');
	});
});

describe('desktop-only runtime cutover audit', () => {
	it('removes Node server runtime, API endpoints, HTTP/SSE adapters, and legacy web scaffolding', () => {
		const removedPaths = [
			'src/lib/server',
			'src/routes/api',
			'src/routes/+page.server.ts',
			'src/routes/pageLoad.ts',
			'src/routes/demo',
			'src/desktop-routes',
			'src/env.ts',
			'drizzle.config.ts',
			'.env.example',
			'src/lib/live/sse.ts',
			'src/lib/live/sse.spec.ts',
			'src/lib/testing/fakeEventSource.ts',
			'src/lib/url/chartQuery.ts',
			'src/lib/url/chartQuery.spec.ts',
			'src/lib/drawings/http.ts',
			'src/lib/market/http.ts',
			'src/routes/page.server.spec.ts',
			'src/routes/page.svelte.spec.ts',
			'src/routes/chartAppearance.svelte.spec.ts',
			'src/routes/live-stream.e2e.ts',
			'src/routes/multi-asset.e2e.ts'
		];

		for (const relPath of removedPaths) {
			expect(fs.existsSync(path.join(repoRoot, relPath)), `expected removed: ${relPath}`).toBe(
				false
			);
		}

		// Preserved non-runtime developer tooling test relocated outside deleted server tree.
		expect(
			fs.existsSync(path.join(repoRoot, 'src/lib/scripts/publishTickets.spec.ts')),
			'expected relocated publishTickets.spec.ts'
		).toBe(true);
	});

	it('removes Node server/DB dependencies and legacy web scripts from package.json', () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
			scripts?: Record<string, string>;
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		};

		const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
		for (const dep of [
			'@sveltejs/adapter-node',
			'better-sqlite3',
			'@types/better-sqlite3',
			'drizzle-orm',
			'drizzle-kit'
		]) {
			expect(allDeps, `expected dependency removed: ${dep}`).not.toHaveProperty(dep);
		}

		expect(pkg.scripts).not.toHaveProperty('build:web');
		expect(pkg.scripts).not.toHaveProperty('preview');
		expect(pkg.scripts?.dev).toBe('node scripts/run-rust.mjs tauri dev');
		expect(pkg.scripts?.build).toBe('node scripts/run-rust.mjs tauri build');
		expect(pkg.scripts?.['dev:frontend']).toBe('node scripts/run-frontend.mjs dev');
		expect(pkg.scripts?.['build:frontend']).toBe('node scripts/run-frontend.mjs build');
	});

	it('configures desktop-only adapter-static in vite.config.ts and renames Vitest project to unit', () => {
		const viteConfig = fs.readFileSync(path.join(repoRoot, 'vite.config.ts'), 'utf8');

		expect(viteConfig).toContain('@sveltejs/adapter-static');
		expect(viteConfig).not.toContain('@sveltejs/adapter-node');
		expect(viteConfig).not.toContain('src/desktop-routes');
		expect(viteConfig).not.toContain('TAURI_DESKTOP');
		expect(viteConfig).not.toContain('DATABASE_URL');
		expect(viteConfig).toContain("name: 'unit'");
		expect(viteConfig).not.toContain("name: 'server'");
	});

	it('configures required unsigned package targets and platform baselines in tauri.conf.json', () => {
		const config = JSON.parse(
			fs.readFileSync(path.join(repoRoot, 'src-tauri', 'tauri.conf.json'), 'utf8')
		) as {
			bundle: {
				active: boolean;
				targets: string[];
				macOS?: { minimumSystemVersion?: string };
				windows?: { webviewInstallMode?: { type?: string } };
			};
		};

		expect(config.bundle.active).toBe(true);
		expect(config.bundle.targets).toEqual(
			expect.arrayContaining(['deb', 'appimage', 'nsis', 'app', 'dmg'])
		);
		expect(config.bundle.macOS?.minimumSystemVersion).toBe('14.0');
		expect(config.bundle.windows?.webviewInstallMode?.type).toBe('downloadBootstrapper');
	});

	it('does not retain stale ALPACA_API_KEY_ID or ALPACA_API_SECRET_KEY env-var hints in src/lib', () => {
		const forbiddenTokens = ['ALPACA_API_KEY_ID', 'ALPACA_API_SECRET_KEY'];
		const libRoot = path.join(repoRoot, 'src', 'lib');
		const selfPath = path.resolve(import.meta.filename);
		const offenders: string[] = [];

		const walk = (dir: string): void => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const fullPath = path.join(dir, entry.name);
				if (entry.isDirectory()) {
					walk(fullPath);
					continue;
				}
				if (path.resolve(fullPath) === selfPath) continue;
				const content = fs.readFileSync(fullPath, 'utf8');
				for (const token of forbiddenTokens) {
					if (content.includes(token)) {
						offenders.push(`${path.relative(repoRoot, fullPath)}: ${token}`);
					}
				}
			}
		};

		walk(libRoot);
		expect(offenders).toEqual([]);
	});
});
