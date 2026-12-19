import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

describe('Desktop Drawings restart persistence (fresh native process)', () => {
	it('restores persisted Rectangle, Ray, and Fibonacci Retracement drawings from SQLite after a full desktop app restart', async () => {
		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => {
				const inst = await chartPage.getAttribute('data-loaded-instrument');
				const drawingCount = Number(await chartPage.getAttribute('data-drawing-count'));
				return inst === 'KRAKEN:BTC/USD' && drawingCount === 3;
			},
			{
				timeout: 20_000,
				timeoutMsg:
					'Expected all 3 BTC/USD drawings created in the previous desktop session to persist across native app restart'
			}
		);
		const magnet = await $('[aria-label="Magnet Mode"]');
		assert.equal(await magnet.getAttribute('aria-pressed'), 'false');
		await $('[aria-label="Magnet strength"]').click();
		assert.equal(await $('button=Strong').getAttribute('aria-checked'), 'true');
		await browser.keys('Escape');
		await magnet.click();
		assert.equal(await magnet.getAttribute('aria-pressed'), 'true');
		const prefsPath = path.join(process.env.TRADINGEYE_E2E_CONFIG_DIR, 'preferences.json');
		await browser.waitUntil(
			async () => {
				const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')).preferences;
				return prefs.magnetMode.enabled === true && prefs.magnetMode.strength === 'strong';
			},
			{
				timeout: 10_000,
				timeoutMsg: 'Expected enabled Strong Magnet Mode to persist before native restart'
			}
		);
	});
});
