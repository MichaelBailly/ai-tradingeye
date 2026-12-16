import assert from 'node:assert/strict';

describe('Desktop shell startup readiness', () => {
	it('launches the static SPA in Tauri v2 and completes a real Rust get_startup_state round trip', async () => {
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
	});
});
