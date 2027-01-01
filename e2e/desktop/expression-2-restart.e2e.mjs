import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

console.log(
	'restores the qualified Chart Expression and Timeframe across a real Electron restart, respects OKX Region, and allows switching back to an ordinary Instrument'
);
{
	const page = $('[data-testid="desktop-chart-page"]');
	await page.waitForExist({ timeout: 20_000 });

	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT * 3 / 2' &&
			(await page.getAttribute('data-loaded-timeframe')) === '4H' &&
			(await page.getAttribute('data-latest-close')) === '80333.625' &&
			(await page.getAttribute('data-latest-volume')) === '0',
		{
			timeout: 20_000,
			timeoutMsg:
				'Expected OKX:BTC/USDT * 3 / 2 (4H) with EEA regional close 80333.625 to restore after restart'
		}
	);
	assert.equal(await $('[data-testid="active-instrument"]').getText(), 'OKX:BTC/USDT * 3 / 2');

	// Switch OKX Region back to Global and confirm regional history updates while identity stays unchanged
	await $('[data-testid="settings-btn"]').click();
	await $('button=Data Providers').click();
	assert.equal(await $('button=Europe (EEA)').getAttribute('aria-pressed'), 'true');
	await $('button=Global').click();
	await browser.keys('Escape');

	await browser.waitUntil(
		async () => (await page.getAttribute('data-latest-close')) === '79684.875',
		{
			timeout: 15_000,
			timeoutMsg: 'Expected Global regional scaled close 79684.875 after switching back to Global'
		}
	);

	// Switch back to an ordinary Instrument and Timeframe
	await $('[data-testid="instrument-switcher-trigger"]').click();
	const searchInput = $('[data-testid="instrument-search-input"]');
	assert.equal(await searchInput.getValue(), 'OKX:BTC/USDT * 3 / 2');
	await searchInput.setValue('ETH/USD');
	const ethOption = $('[data-instrument="KRAKEN:ETH/USD"]');
	await ethOption.waitForDisplayed({ timeout: 15_000 });
	await ethOption.click();

	await $('button=1D').click();
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:ETH/USD' &&
			(await page.getAttribute('data-loaded-timeframe')) === '1D' &&
			Number(await page.getAttribute('data-latest-volume')) > 0,
		{
			timeout: 15_000,
			timeoutMsg: 'Expected switch back to ordinary KRAKEN:ETH/USD (1D) with volume restored'
		}
	);

	const configDir = process.env.TRADINGEYE_E2E_CONFIG_DIR;
	assert.ok(configDir, 'Expected TRADINGEYE_E2E_CONFIG_DIR to be set');
	const prefsPath = path.join(configDir, 'preferences.json');
	await browser.waitUntil(
		async () => {
			if (!fs.existsSync(prefsPath)) return false;
			try {
				const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
				return (
					raw.version === 1 &&
					raw.preferences?.instrument === 'KRAKEN:ETH/USD' &&
					raw.preferences?.timeframe === '1D'
				);
			} catch {
				return false;
			}
		},
		{
			timeout: 15_000,
			timeoutMsg: 'Expected preferences.json to persist ordinary KRAKEN:ETH/USD and 1D'
		}
	);
}
