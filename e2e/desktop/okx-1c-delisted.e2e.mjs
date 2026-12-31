import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import { setOkxMode } from './okxControl.mjs';

const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-latest-close')) === '53123.25' &&
		(await page.getAttribute('data-drawing-count')) === '1',
	{ timeout: 15000 }
);
assert.equal(await page.getAttribute('data-selected-instrument'), 'OKX:BTC/USDT');
assert.equal(await page.getAttribute('data-candle-count'), '5');
assert.match(await $('[data-testid="pair-unavailable"]').getText(), /OKX:BTC\/USDT is unavailable/);
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('button[data-instrument="KRAKEN:BTC/USD"]').waitForExist();
assert.equal(await $('button[data-instrument="OKX:BTC/USDT"]').isExisting(), false);
await setOkxMode('online');
