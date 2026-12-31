import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';

const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT' &&
		(await page.getAttribute('data-loaded-timeframe')) === '4H' &&
		(await page.getAttribute('data-drawing-count')) === '1',
	{ timeout: 15000 }
);
assert.equal(await page.getAttribute('data-latest-close'), '53555.75');
await $('[data-testid="settings-btn"]').click();
await $('button=Data Providers').click();
assert.equal(await $('button=Europe (EEA)').getAttribute('aria-pressed'), 'true');
await $('button=Global').click();
await browser.keys('Escape');
await browser.waitUntil(async () => (await page.getAttribute('data-latest-close')) === '53123.25', {
	timeout: 10000
});
assert.equal(await page.getAttribute('data-drawing-count'), '1');
assert.equal(await page.getAttribute('data-latest-close'), '53123.25');
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('[data-testid="market-tab-crypto"]').click();
assert.equal(await $('button=All Exchanges').getAttribute('aria-pressed'), 'true');
await $('[data-instrument="KRAKEN:BTC/USDT"]').click();
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USDT' &&
		(await page.getAttribute('data-drawing-count')) === '0',
	{ timeout: 15000 }
);
assert.equal(await page.getAttribute('data-latest-close'), '42470.5');
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('[data-instrument="KRAKEN:BTC/USD"]').click();
await $('button=1D').click();
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USD' &&
		(await page.getAttribute('data-loaded-timeframe')) === '1D',
	{ timeout: 15000 }
);
