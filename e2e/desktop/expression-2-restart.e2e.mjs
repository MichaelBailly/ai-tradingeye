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
			(await page.getAttribute('data-latest-volume')) === '0' &&
			Number(await page.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 20_000,
			timeoutMsg:
				'Expected OKX:BTC/USDT * 3 / 2 (4H) with EEA regional close 80333.625 and its persisted Drawing to restore after restart'
		}
	);
	assert.match(
		await $('[data-testid="active-instrument"]').getText(),
		/^(?:OKX:)?BTCUSDT \* 3 \/ 2$/
	);

	// Verify the negative-anchor Drawing on OKX:BTC/USDT - 60000 survived the real Electron restart (same EEA region so line is at canvas center)
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('OKX:BTC/USDT - 60000');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT - 60000' &&
			Number(await page.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 15_000,
			timeoutMsg:
				'Expected negative-anchor Drawing on OKX:BTC/USDT - 60000 to survive Electron restart'
		}
	);
	const canvas = await $('[data-testid="candlestick-canvas"]');
	await canvas.waitForDisplayed({ timeout: 10_000 });
	await browser
		.action('pointer', { parameters: { pointerType: 'mouse' } })
		.move({ origin: canvas, x: 0, y: 0 })
		.down()
		.up()
		.perform();
	const signedSettingsBtn = $(
		'[data-testid="horizontal-line-floating-toolbar"] [data-testid="toolbar-settings-btn"]'
	);
	await signedSettingsBtn.waitForDisplayed({ timeout: 10_000 });
	await signedSettingsBtn.click();
	const signedPriceInput = $('[data-testid="settings-price-1"]');
	await signedPriceInput.waitForDisplayed({ timeout: 10_000 });
	assert.ok(
		Number(await signedPriceInput.getValue()) < 0,
		'Expected restored Horizontal Line anchor to remain negative after restart'
	);
	await browser.keys('Escape');

	// Verify the multi-Instrument ratio Drawing survived Electron restart and that reversing the ratio,
	// changing Exchange, or rewriting division as reciprocal multiplication isolates Drawings
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('BTCUSD / ETHUSD');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USD / KRAKEN:ETH/USD' &&
			Number(await page.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 15_000,
			timeoutMsg:
				'Expected multi-Instrument ratio KRAKEN:BTC/USD / KRAKEN:ETH/USD Drawing to survive Electron restart'
		}
	);
	for (const [draft, canonical] of [
		['ETHUSD / BTCUSD', 'KRAKEN:ETH/USD / KRAKEN:BTC/USD'],
		['BTCUSD * (1 / ETHUSD)', 'KRAKEN:BTC/USD * (1 / KRAKEN:ETH/USD)'],
		['OKX:BTC/USDT / KRAKEN:ETH/USD', 'OKX:BTC/USDT / KRAKEN:ETH/USD']
	]) {
		await $('[data-testid="instrument-switcher-trigger"]').click();
		await $('[data-testid="instrument-search-input"]').setValue(draft);
		await browser.keys('Enter');
		await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
		await browser.waitUntil(
			async () =>
				(await page.getAttribute('data-loaded-instrument')) === canonical &&
				Number(await page.getAttribute('data-drawing-count')) === 0,
			{
				timeout: 15_000,
				timeoutMsg: `Expected ${canonical} to isolate Drawings from KRAKEN:BTC/USD / KRAKEN:ETH/USD`
			}
		);
	}

	// Return to OKX:BTC/USDT * 3 / 2 before switching OKX Region back to Global
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('OKX:BTC/USDT * 3 / 2');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT * 3 / 2' &&
			Number(await page.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 15_000,
			timeoutMsg: 'Expected return to OKX:BTC/USDT * 3 / 2 with its persisted Drawing'
		}
	);

	// Switch OKX Region back to Global and confirm regional history updates while identity & Drawings stay unchanged
	await $('[data-testid="settings-btn"]').click();
	await $('button=Data Providers').click();
	assert.equal(await $('button=Europe (EEA)').getAttribute('aria-pressed'), 'true');
	await $('button=Global').click();
	await browser.keys('Escape');

	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-latest-close')) === '79684.875' &&
			Number(await page.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 15_000,
			timeoutMsg:
				'Expected Global regional scaled close 79684.875 and persisted Drawing after switching back to Global'
		}
	);

	// Verify distinct expressions (grouping, reciprocal rewrite, Exchange) and ordinary Instrument isolate Drawings after restart
	for (const [draft, canonical] of [
		['OKX:BTC/USDT * (3 / 2)', 'OKX:BTC/USDT * (3 / 2)'],
		['OKX:BTC/USDT * 3 * (1 / 2)', 'OKX:BTC/USDT * 3 * (1 / 2)'],
		['KRAKEN:BTC/USDT * 3 / 2', 'KRAKEN:BTC/USDT * 3 / 2']
	]) {
		await $('[data-testid="instrument-switcher-trigger"]').click();
		await $('[data-testid="instrument-search-input"]').setValue(draft);
		await browser.keys('Enter');
		await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
		await browser.waitUntil(
			async () =>
				(await page.getAttribute('data-loaded-instrument')) === canonical &&
				Number(await page.getAttribute('data-drawing-count')) === 0,
			{
				timeout: 15_000,
				timeoutMsg: `Expected ${canonical} to isolate Drawings after restart`
			}
		);
	}

	// Ordinary Instrument OKX:BTC/USDT is also isolated from OKX:BTC/USDT * 3 / 2
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('OKX:BTC/USDT');
	const okxOption = $('[data-instrument="OKX:BTC/USDT"]');
	await okxOption.waitForDisplayed({ timeout: 15_000 });
	await okxOption.click();
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT' &&
			Number(await page.getAttribute('data-drawing-count')) === 0,
		{
			timeout: 15_000,
			timeoutMsg: 'Expected ordinary OKX:BTC/USDT to isolate Drawings from OKX:BTC/USDT * 3 / 2'
		}
	);

	// Returning via an equivalent spelling restores the persisted Chart Expression Drawing
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-testid="instrument-search-input"]').setValue('((okx:btc/usdt*3)/2)');
	await browser.keys('Enter');
	await $('[data-testid="instrument-switcher-popover"]').waitForExist({ reverse: true });
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'OKX:BTC/USDT * 3 / 2' &&
			Number(await page.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 15_000,
			timeoutMsg:
				'Expected returning to ((okx:btc/usdt*3)/2) to restore the persisted Drawing after restart'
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
