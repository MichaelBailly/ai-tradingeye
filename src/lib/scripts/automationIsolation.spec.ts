import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('isolates renderer privileges and excludes the desktop test entry from production', () => {
	const shell = readFileSync('desktop/shell.ts', 'utf8');
	for (const flag of ['sandbox: true', 'contextIsolation: true', 'nodeIntegration: false'])
		expect(shell).toContain(flag);
	const preload = readFileSync('desktop/preload.ts', 'utf8');
	expect(preload).not.toContain('e2e_');
	const config = JSON.parse(readFileSync('package.json', 'utf8')) as {
		build: { files: string[] };
		scripts: Record<string, string>;
	};
	expect(config.scripts['build:main']).not.toContain('e2e');
	expect(config.build.files).toEqual(['build-desktop/**', 'dist/**', 'desktop/icon.png']);
});
