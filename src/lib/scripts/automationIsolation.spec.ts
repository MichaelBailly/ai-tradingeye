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
