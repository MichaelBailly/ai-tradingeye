import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

describe('Desktop guarded close, write draining, and teardown', () => {
	it('intercepts close during held writes, keeps window open with Retry/Cancel/Quit Anyway, recovers on Cancel Close, and drains cleanly on prepare_shutdown', async () => {
		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-candle-count')) > 0,
			{
				timeout: 20_000,
				timeoutMsg: 'Expected chart candles to load before testing guarded close'
			}
		);

		// 1. Verify WebView page-load reload teardown cleans up and re-hydrates cleanly
		await browser.refresh();
		const reloadedChart = await $('[data-testid="desktop-chart-page"]');
		await reloadedChart.waitForExist({ timeout: 20_000 });
		await browser.waitUntil(
			async () => Number(await reloadedChart.getAttribute('data-candle-count')) > 0,
			{
				timeout: 20_000,
				timeoutMsg: 'Expected chart to reload cleanly after WebView page-load teardown'
			}
		);

		// Ensure timezone starts at Local so clicking UTC below always triggers a real preference write
		const localBtn = await $('[data-testid="tz-local"]');
		if ((await localBtn.getAttribute('aria-pressed')) !== 'true') {
			await localBtn.click();
			await browser.waitUntil(
				async () => (await localBtn.getAttribute('aria-pressed')) === 'true',
				{ timeout: 5_000, timeoutMsg: 'Expected timezone to reset to Local before hold test' }
			);
			const prePrepare = await browser.execute(async () => {
				return await window.__TAURI__.core.invoke('prepare_shutdown');
			});
			assert.deepEqual(prePrepare, { state: 'ready' });
		}

		// 2. Hold backend writes via the strictly e2e-gated Rust write gate
		await browser.execute(async () => {
			await window.__TAURI__.core.invoke('e2e_set_hold_writes', { hold: true });
		});

		try {
			// Trigger a real preference write (toggle UTC timezone)
			const utcBtn = await $('[data-testid="tz-utc"]');
			await utcBtn.click();

			// Wait until Rust has the write in flight and held by the E2E gate
			await browser.waitUntil(
				async () => {
					const status = await browser.execute(async () => {
						return await window.__TAURI__.core.invoke('e2e_get_write_gate_status');
					});
					return status.inFlightWrites >= 1 && status.heldWrites >= 1;
				},
				{
					timeout: 10_000,
					timeoutMsg: 'Expected preference write to be held by the E2E write gate'
				}
			);

			// Request sole-window close -> intercepted by onCloseRequested, hits 5s deadline, keeps window open
			await browser.execute(() => {
				void window.__TAURI__.window.getCurrentWindow().close();
			});

			const dialog = await $('[data-testid="close-guard-dialog"]');
			await dialog.waitForDisplayed({ timeout: 10_000 });

			await browser.waitUntil(
				async () =>
					(await dialog.getAttribute('data-shutdown-phase')) === 'blocked' &&
					(await dialog.getAttribute('data-shutdown-reason')) === 'timeout',
				{
					timeout: 10_000,
					timeoutMsg: 'Expected guarded close dialog to report timeout after 5s deadline'
				}
			);

			assert.equal(await $('[data-testid="close-guard-retry"]').isDisplayed(), true);
			assert.equal(await $('[data-testid="close-guard-cancel"]').isDisplayed(), true);
			assert.equal(await $('[data-testid="close-guard-quit-anyway"]').isDisplayed(), true);

			// 3. Cancel Close keeps the window open and interactive
			await $('[data-testid="close-guard-cancel"]').click();
			await browser.waitUntil(async () => !(await dialog.isExisting()), {
				timeout: 5_000,
				timeoutMsg: 'Expected Cancel Close to dismiss the close guard dialog'
			});
			assert.equal(await reloadedChart.isDisplayed(), true);
		} finally {
			// Release the held write so it completes cleanly in Rust without being replayed
			await browser.execute(async () => {
				await window.__TAURI__.core.invoke('e2e_set_hold_writes', { hold: false });
			});
		}

		// 4. Verify the previously held write drained cleanly and prepare_shutdown now reports ready
		const prepareResult = await browser.execute(async () => {
			return await window.__TAURI__.core.invoke('prepare_shutdown');
		});
		assert.deepEqual(prepareResult, { state: 'ready' });

		// 5. Verify preferences.json on disk reflects UTC preference persisted by the drained write
		const configDir = process.env.TRADINGEYE_E2E_CONFIG_DIR;
		assert.ok(configDir, 'Expected TRADINGEYE_E2E_CONFIG_DIR to be set');
		const prefsPath = path.join(configDir, 'preferences.json');
		await browser.waitUntil(
			async () => {
				if (!fs.existsSync(prefsPath)) return false;
				try {
					const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
					return raw.version === 1 && raw.preferences?.timezone === 'utc';
				} catch {
					return false;
				}
			},
			{
				timeout: 10_000,
				timeoutMsg: 'Expected drained UTC preference to persist to preferences.json'
			}
		);
	});
});
