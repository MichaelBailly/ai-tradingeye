import { describe, expect, it } from 'vitest';
import {
	evaluatePrerequisites,
	formatPrerequisiteReport
} from '../../../scripts/prerequisites.mjs';

interface PrerequisiteCheck {
	name: string;
	status: 'ok' | 'warn' | 'error';
	message: string;
	hint?: string;
}

describe('evaluatePrerequisites', () => {
	it('passes on Linux when pinned Node, npm, Rust, and WebKitGTK 4.1 toolchain are present', () => {
		const result = evaluatePrerequisites({
			platform: 'linux',
			expectedNode: '26.15.0',
			actualNode: '26.15.0',
			expectedNpm: '11.21.3',
			actualNpm: '11.21.3',
			expectedRust: '1.100.1',
			actualRust: '1.100.1',
			hasRustup: true,
			hasRustfmt: true,
			hasClippy: true,
			linuxPkgConfig: true,
			linuxWebkit: '2.54.3',
			linuxGtk: '3.24.52',
			linuxCc: true,
			linuxXvfb: true
		});

		expect(result.ok).toBe(true);
		expect(result.checks.every((check: PrerequisiteCheck) => check.status === 'ok')).toBe(true);
	});

	it('reports actionable Ubuntu 22.04 package hints when Linux native libraries are missing', () => {
		const result = evaluatePrerequisites({
			platform: 'linux',
			expectedNode: '26.15.0',
			actualNode: '26.15.0',
			expectedNpm: '11.21.3',
			actualNpm: '11.21.3',
			expectedRust: '1.100.1',
			actualRust: null,
			hasRustup: false,
			hasRustfmt: false,
			hasClippy: false,
			linuxPkgConfig: true,
			linuxWebkit: null,
			linuxGtk: null,
			linuxCc: false,
			linuxXvfb: false
		});

		expect(result.ok).toBe(false);
		const report = formatPrerequisiteReport(result);
		expect(report).toContain('libwebkit2gtk-4.1-dev');
		expect(report).toContain('rustup');
		expect(report).toContain('xvfb');
	});

	it('warns without failing when system rustc matches major.minor without rustup', () => {
		const result = evaluatePrerequisites({
			platform: 'linux',
			expectedNode: '26.15.0',
			actualNode: '26.15.0',
			expectedNpm: '11.21.3',
			actualNpm: '11.21.3',
			expectedRust: '1.100.1',
			actualRust: '1.100.0',
			hasRustup: false,
			hasRustfmt: true,
			hasClippy: true,
			linuxPkgConfig: true,
			linuxWebkit: '2.54.3',
			linuxGtk: '3.24.52',
			linuxCc: true,
			linuxXvfb: true
		});

		expect(result.ok).toBe(true);
		expect(
			result.checks.some(
				(check: PrerequisiteCheck) => check.name === 'rustup' && check.status === 'warn'
			)
		).toBe(true);
	});

	it('checks Xcode Command Line Tools on macOS', () => {
		const result = evaluatePrerequisites({
			platform: 'darwin',
			expectedNode: '26.15.0',
			actualNode: '26.15.0',
			expectedNpm: '11.21.3',
			actualNpm: '11.21.3',
			expectedRust: '1.100.1',
			actualRust: '1.100.1',
			hasRustup: true,
			hasRustfmt: true,
			hasClippy: true,
			macosXcodeClt: false
		});

		expect(result.ok).toBe(false);
		expect(formatPrerequisiteReport(result)).toContain('xcode-select --install');
	});

	it('checks Visual Studio C++ Build Tools on Windows', () => {
		const result = evaluatePrerequisites({
			platform: 'win32',
			expectedNode: '26.15.0',
			actualNode: '26.15.0',
			expectedNpm: '11.21.3',
			actualNpm: '11.21.3',
			expectedRust: '1.100.1',
			actualRust: '1.100.1',
			hasRustup: true,
			hasRustfmt: true,
			hasClippy: true,
			windowsMsvc: false
		});

		expect(result.ok).toBe(false);
		expect(formatPrerequisiteReport(result)).toContain('Visual Studio');
	});
});
