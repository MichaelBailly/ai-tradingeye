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
const cryptoTab = $('[data-testid="market-tab-crypto"]');
const okxFilter = $('button=OKX');
await cryptoTab.click();
await okxFilter.click();
for (const key of 'btcusdt') await browser.keys(key);
assert.equal(await $('[data-testid="instrument-search-input"]').getValue(), 'btcusdt');
const okx = $('[data-instrument="OKX:BTC/USDT"]');
await okx.waitForDisplayed();
assert.match(await okx.getText(), /OKX/);
assert.equal(await $('[data-instrument="KRAKEN:BTC/USDT"]').isExisting(), false);
await browser.keys('Enter');
await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
await $('[data-testid="instrument-switcher-trigger"]').click();
assert.equal(await okxFilter.getAttribute('aria-pressed'), 'true');
await $('[data-testid="market-tab-all"]').click();
assert.equal(await okxFilter.isExisting(), false);
await $('[data-instrument="KRAKEN:BTC/USDT"]').waitForDisplayed();
await cryptoTab.click();
assert.equal(await okxFilter.getAttribute('aria-pressed'), 'true');
await browser.keys('Escape');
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
await $('[data-testid="settings-btn"]').click();
await $('button=Data Providers').click();
await $('button=Europe (EEA)').click();
await browser.keys('Escape');
await browser.waitUntil(async () => (await page.getAttribute('data-latest-close')) === '53555.75', {
	timeout: 10000
});
assert.equal(await page.getAttribute('data-drawing-count'), '1');

await setOkxMode('offline');
