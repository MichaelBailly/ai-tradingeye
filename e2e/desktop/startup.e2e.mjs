import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

describe('Desktop shell startup readiness', () => {
	it('initializes local SQLite storage in the isolated data directory and reaches ready via Rust IPC', async () => {
		const shell = await $('[data-testid="desktop-startup-shell"]');
		await shell.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => (await shell.getAttribute('data-startup-state')) === 'ready',
			{
				timeout: 20_000,
				timeoutMsg: 'Expected desktop shell to reach ready state via Rust IPC'
			}
		);

		const status = await $('[data-testid="desktop-startup-status"]');
		const text = await status.getText();
		assert.equal(text.trim(), 'Desktop runtime ready');

		const dataDir = process.env.TRADINGEYE_E2E_DATA_DIR;
		assert.ok(dataDir, 'Expected TRADINGEYE_E2E_DATA_DIR to be set for isolated desktop E2E');
		const dbPath = path.join(dataDir, 'tradingeye.db');
		assert.equal(
			fs.existsSync(dbPath),
			true,
			`Expected SQLite database to be initialized at ${dbPath}`
		);
	});
});
