import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

console.log(
	'selects a qualified single-Instrument Chart Expression, switches OKX Region, and persists canonical selection and Timeframe'
);
{
	const page = $('[data-testid="desktop-chart-page"]');
	await page.waitForExist({ timeout: 20_000 });

	// Open switcher and wait for OKX catalog to load before submitting a qualified OKX expression
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-instrument="OKX:BTC/USDT"]').waitForExist({ timeout: 15_000 });

	const searchInput = $('[data-testid="instrument-search-input"]');
	await searchInput.setValue('OKX:BTC/USDT * 3 / 2');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });

	await $('button=4H').click();
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT * 3 / 2' &&
			(await page.getAttribute('data-loaded-timeframe')) === '4H' &&
			(await page.getAttribute('data-latest-close')) === '79684.875' &&
			(await page.getAttribute('data-latest-volume')) === '0',
		{
			timeout: 15_000,
			timeoutMsg: 'Expected OKX:BTC/USDT * 3 / 2 (4H) to load with Global scaled close 79684.875'
		}
	);

	// Switch OKX Region to Europe (EEA) and verify separate regional history without changing expression identity
	await $('[data-testid="settings-btn"]').click();
	await $('button=Data Providers').click();
	await $('button=Europe (EEA)').click();
	await browser.keys('Escape');

	await browser.waitUntil(
		async () => (await page.getAttribute('data-latest-close')) === '80333.625',
		{
			timeout: 15_000,
			timeoutMsg: 'Expected EEA regional scaled close 80333.625 after switching OKX Region'
		}
	);

	// Create a Horizontal Line Drawing on OKX:BTC/USDT * 3 / 2 and verify persistence across Timeframes & equivalent spellings
	const canvas = await $('[data-testid="candlestick-canvas"]');
	await canvas.waitForDisplayed({ timeout: 10_000 });
	await $('[data-testid="tool-horizontal-line"]').click();
	await browser
		.action('pointer', { parameters: { pointerType: 'mouse' } })
		.move({ origin: canvas, x: 0, y: 0 })
		.down()
		.up()
		.perform();

	await browser.waitUntil(async () => Number(await page.getAttribute('data-drawing-count')) === 1, {
		timeout: 10_000,
		timeoutMsg: 'Expected Horizontal Line drawing to be persisted for OKX:BTC/USDT * 3 / 2'
	});

	// Create a signed Drawing with a negative anchor on a negative expression (OKX:BTC/USDT - 60000)
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('OKX:BTC/USDT - 60000');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT - 60000' &&
			Number(await page.getAttribute('data-latest-close')) < 0,
		{
			timeout: 15_000,
			timeoutMsg: 'Expected OKX:BTC/USDT - 60000 to load with negative prices'
		}
	);
	await $('[data-testid="tool-horizontal-line"]').click();
	await browser
		.action('pointer', { parameters: { pointerType: 'mouse' } })
		.move({ origin: canvas, x: 0, y: 0 })
		.down()
		.up()
		.perform();
	await browser.waitUntil(async () => Number(await page.getAttribute('data-drawing-count')) === 1, {
		timeout: 10_000,
		timeoutMsg: 'Expected negative-price Horizontal Line drawing to persist on OKX:BTC/USDT - 60000'
	});
	// Confirm placed price is negative in Horizontal Line Settings modal
	await $(
		'[data-testid="horizontal-line-floating-toolbar"] [data-testid="toolbar-settings-btn"]'
	).click();
	const signedPriceInput = $('[data-testid="settings-price-1"]');
	await signedPriceInput.waitForDisplayed({ timeout: 5_000 });
	assert.ok(
		Number(await signedPriceInput.getValue()) < 0,
		'Expected placed Horizontal Line anchor to be negative'
	);
	await browser.keys('Escape');

	// Create a Drawing on a multi-Instrument ratio (BTCUSD / ETHUSD -> KRAKEN:BTC/USD / KRAKEN:ETH/USD)
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('BTCUSD / ETHUSD');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USD / KRAKEN:ETH/USD' &&
			(await page.getAttribute('data-latest-volume')) === '0' &&
			Number(await page.getAttribute('data-latest-close')) > 10,
		{
			timeout: 15_000,
			timeoutMsg: 'Expected multi-Instrument ratio KRAKEN:BTC/USD / KRAKEN:ETH/USD to load'
		}
	);
	await $('[data-testid="tool-horizontal-line"]').click();
	await browser
		.action('pointer', { parameters: { pointerType: 'mouse' } })
		.move({ origin: canvas, x: 0, y: 0 })
		.down()
		.up()
		.perform();
	await browser.waitUntil(async () => Number(await page.getAttribute('data-drawing-count')) === 1, {
		timeout: 10_000,
		timeoutMsg: 'Expected Horizontal Line drawing to persist on KRAKEN:BTC/USD / KRAKEN:ETH/USD'
	});

	// Equivalent spelling keeps the same Drawing attached on OKX:BTC/USDT * 3 / 2
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('((okx:btc-usdt * 3) / 2)');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT * 3 / 2' &&
			Number(await page.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 15_000,
			timeoutMsg: 'Expected OKX:BTC/USDT * 3 / 2 to keep its persisted Drawing'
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
					raw.preferences?.instrument === 'OKX:BTC/USDT * 3 / 2' &&
					raw.preferences?.timeframe === '4H'
				);
			} catch {
				return false;
			}
		},
		{
			timeout: 15_000,
			timeoutMsg: 'Expected preferences.json to persist OKX:BTC/USDT * 3 / 2 and 4H'
		}
	);
}
