import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

describe('Magnet Mode enabled preference after native restart', () => {
	it('restores enabled Strong and keeps Ctrl inversion transient', async () => {
		const page = await $('[data-testid="desktop-chart-page"]');
		await page.waitForExist({ timeout: 20_000 });
		const magnet = await $('[aria-label="Magnet Mode"]');
		assert.equal(await magnet.getAttribute('aria-pressed'), 'true');
		await $('[aria-label="Magnet strength"]').click();
		assert.equal(await $('button=Strong').getAttribute('aria-checked'), 'true');
		await browser.keys('Escape');
		await $('[data-testid="tool-ray"]').click();
		await browser.action('key').down('\uE009').perform(true);
		try {
			assert.equal(await magnet.getAttribute('aria-pressed'), 'true');
			// A separate preference write while Ctrl is held must still persist enabled Strong.
			const utc = await $('[data-testid="tz-utc"]');
			const before = await utc.getAttribute('aria-pressed');
			await (before === 'true' ? $('[data-testid="tz-local"]') : utc).click();
			const prefsPath = path.join(process.env.TRADINGEYE_E2E_CONFIG_DIR, 'preferences.json');
			await browser.waitUntil(
				async () => {
					const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')).preferences;
					return (
						prefs.timezone === (before === 'true' ? 'local' : 'utc') &&
						prefs.magnetMode.enabled === true &&
						prefs.magnetMode.strength === 'strong'
					);
				},
				{
					timeout: 10_000,
					timeoutMsg: 'Expected Ctrl inversion to leave persisted Magnet Mode unchanged'
				}
			);
		} finally {
			await browser.action('key').up('\uE009').perform();
		}
		await $('[data-testid="tool-pointer"]').click();
		await magnet.click();
		assert.equal(await magnet.getAttribute('aria-pressed'), 'false');
	});
});
