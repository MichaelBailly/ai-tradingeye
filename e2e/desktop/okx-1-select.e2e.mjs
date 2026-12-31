import { setOkxMode } from './okxControl.mjs';
import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';

const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await $('[data-testid="settings-btn"]').click();
await $('button=Data Providers').click();
assert.match(await $('[data-testid="okx-provider-row"]').getText(), /Built-in/);
await browser.keys('Escape');
await setOkxMode('hold');
const trigger = $('[data-testid="instrument-switcher-trigger"]');
await trigger.click();
await $('button[data-instrument="KRAKEN:BTC/USD"]').waitForExist({ timeout: 5000 });
await setOkxMode('offline');
const warning = $('[data-testid="catalog-error"]');
await warning.waitForExist();
assert.match(await warning.getText(), /OKX catalog (unavailable|stale)/);
await browser.keys('Escape');
await $('[data-testid="settings-btn"]').click();
await $('button=Data Providers').click();
assert.match(await $('[data-testid="settings-catalog-error"]').getText(), /OKX/);
await browser.keys('Escape');
await setOkxMode('online');
await trigger.click();
await warning.waitForExist({ reverse: true });
await $('button[data-instrument="OKX:BTC/USDT"]').click();
await $('button=4H').click();
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT' &&
		(await page.getAttribute('data-loaded-timeframe')) === '4H' &&
		(await page.getAttribute('data-latest-close')) === '53123.25',
	{ timeout: 15000 }
);
assert.equal(await page.getAttribute('data-latest-volume'), '12.5');
await $('[data-testid="tool-horizontal-line"]').click();
await browser
	.action('pointer', { parameters: { pointerType: 'mouse' } })
	.move({ origin: $('[data-testid="candlestick-canvas"]'), x: 0, y: 0 })
	.down()
	.up()
	.perform();
await browser.waitUntil(async () => (await page.getAttribute('data-drawing-count')) === '1', {
	timeout: 10000
});

await setOkxMode('offline');
