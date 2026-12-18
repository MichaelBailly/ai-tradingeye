import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { hasSccache, resolveRustBuildEnv, resolveRustCommand } from '../../../scripts/run-rust.mjs';

describe('run-rust sccache detection and environment resolution', () => {
	it('enables sccache and disables Cargo incremental compilation when sccache is installed', () => {
		const probe = vi.fn(() => true);
		const result = resolveRustBuildEnv({ PATH: '/usr/bin' }, { probe });

		expect(probe).toHaveBeenCalledWith('sccache', ['--version']);
		expect(result.usingSccache).toBe(true);
		expect(result.source).toBe('detected');
		expect(result.env.RUSTC_WRAPPER).toBe('sccache');
		expect(result.env.CARGO_INCREMENTAL).toBe('0');
	});

	it('leaves the environment unchanged when sccache is not installed', () => {
		const probe = vi.fn(() => false);
		const baseEnv = { PATH: '/usr/bin' };
		const result = resolveRustBuildEnv(baseEnv, { probe });

		expect(probe).toHaveBeenCalledWith('sccache', ['--version']);
		expect(result.usingSccache).toBe(false);
		expect(result.source).toBe('unavailable');
		expect(result.env).toEqual(baseEnv);
		expect(result.env).not.toBe(baseEnv);
		expect(result.env.RUSTC_WRAPPER).toBeUndefined();
		expect(result.env.CARGO_INCREMENTAL).toBeUndefined();
	});

	it('preserves explicit empty RUSTC_WRAPPER opt-out without probing sccache', () => {
		const probe = vi.fn(() => true);
		const result = resolveRustBuildEnv({ RUSTC_WRAPPER: '' }, { probe });

		expect(probe).not.toHaveBeenCalled();
		expect(result.usingSccache).toBe(false);
		expect(result.source).toBe('explicit');
		expect(result.env.RUSTC_WRAPPER).toBe('');
		expect(result.env.CARGO_INCREMENTAL).toBeUndefined();
	});

	it('preserves explicit custom RUSTC_WRAPPER values without overriding CARGO_INCREMENTAL', () => {
		const probe = vi.fn(() => true);
		const result = resolveRustBuildEnv({ RUSTC_WRAPPER: '/opt/bin/custom-sccache' }, { probe });

		expect(probe).not.toHaveBeenCalled();
		expect(result.usingSccache).toBe(false);
		expect(result.source).toBe('explicit');
		expect(result.env.RUSTC_WRAPPER).toBe('/opt/bin/custom-sccache');
		expect(result.env.CARGO_INCREMENTAL).toBeUndefined();
	});

	it('respects an explicit CARGO_INCREMENTAL value even when auto-enabling sccache', () => {
		const result = resolveRustBuildEnv({ CARGO_INCREMENTAL: '1' }, { hasSccache: true });

		expect(result.usingSccache).toBe(true);
		expect(result.env.RUSTC_WRAPPER).toBe('sccache');
		expect(result.env.CARGO_INCREMENTAL).toBe('1');
	});

	it('delegates hasSccache probe cleanly', () => {
		expect(hasSccache(() => true)).toBe(true);
		expect(hasSccache(() => false)).toBe(false);
	});
});

describe('resolveRustCommand', () => {
	it('resolves cargo without shell execution', () => {
		const resolved = resolveRustCommand('cargo', ['test', '--locked'], {
			repoRoot: '/repo',
			platform: 'linux'
		});

		expect(resolved).toEqual({
			command: 'cargo',
			args: ['test', '--locked'],
			shell: false
		});
	});

	it('resolves local tauri binary for POSIX and Windows', () => {
		const linux = resolveRustCommand('tauri', ['build', '--bundles', 'deb'], {
			repoRoot: '/repo',
			platform: 'linux'
		});
		expect(linux).toEqual({
			command: path.join('/repo', 'node_modules', '.bin', 'tauri'),
			args: ['build', '--bundles', 'deb'],
			shell: false
		});

		const win = resolveRustCommand('tauri', ['dev'], {
			repoRoot: 'C:\\repo',
			platform: 'win32'
		});
		expect(win).toEqual({
			command: path.join('C:\\repo', 'node_modules', '.bin', 'tauri.cmd'),
			args: ['dev'],
			shell: true
		});
	});

	it('rejects unsupported tool names', () => {
		expect(() => resolveRustCommand('rustc', [])).toThrow(/Usage:/);
	});
});
