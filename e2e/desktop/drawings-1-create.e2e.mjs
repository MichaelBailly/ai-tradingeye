import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

async function dragOnCanvas(canvas, fromX, fromY, toX, toY) {
	await browser
		.action('pointer', { parameters: { pointerType: 'mouse' } })
		.move({ origin: canvas, x: fromX, y: fromY })
		.down()
		.move({ origin: canvas, x: toX, y: toY, duration: 80 })
		.up()
		.perform();
}

console.log(
	'creates Rectangle, Ray, Fibonacci Retracement, and Horizontal Line drawings, isolates per Instrument, and restores them after app restart'
);
{
	const chartPage = await $('[data-testid="desktop-chart-page"]');
	await chartPage.waitForExist({ timeout: 20_000 });

	// Wait for initial BTC/USD 1D candles to load
	await browser.waitUntil(
		async () => {
			const inst = await chartPage.getAttribute('data-loaded-instrument');
			const count = Number(await chartPage.getAttribute('data-candle-count'));
			return inst === 'KRAKEN:BTC/USD' && count === 4;
		},
		{
			timeout: 20_000,
			timeoutMsg: 'Expected initial KRAKEN:BTC/USD candles to load'
		}
	);

	const canvas = await $('[data-testid="candlestick-canvas"]');
	await canvas.waitForDisplayed({ timeout: 10_000 });

	// 1. Create a Rectangle via drag gesture
	await $('[data-testid="tool-rectangle"]').click();
	await dragOnCanvas(canvas, -120, -40, -40, 40);

	await browser.waitUntil(
		async () => Number(await chartPage.getAttribute('data-drawing-count')) === 1,
		{
			timeout: 10_000,
			timeoutMsg: 'Expected Rectangle drawing to be created and persisted'
		}
	);

	// 2. Create a Ray via drag gesture (distinct origin and direction anchors)
	await $('[data-testid="tool-ray"]').click();
	await dragOnCanvas(canvas, -80, 20, 40, -30);

	await browser.waitUntil(
		async () => Number(await chartPage.getAttribute('data-drawing-count')) === 2,
		{
			timeout: 10_000,
			timeoutMsg: 'Expected Ray drawing to be created and persisted'
		}
	);

	// 3. Create a Fibonacci Retracement via drag gesture
	await $('[data-testid="tool-fibonacci-retracement"]').click();
	await dragOnCanvas(canvas, -100, 60, 80, -60);

	await browser.waitUntil(
		async () => Number(await chartPage.getAttribute('data-drawing-count')) === 3,
		{
			timeout: 10_000,
			timeoutMsg: 'Expected Fibonacci Retracement drawing to be created and persisted'
		}
	);

	// 3b. Create a Horizontal Line via single click, drag vertically, edit Settings, save/apply template, lock/unlock, copy/paste
	await $('[data-testid="tool-horizontal-line"]').click();
	await browser
		.action('pointer', { parameters: { pointerType: 'mouse' } })
		.move({ origin: canvas, x: 0, y: 0 })
		.down()
		.up()
		.perform();

	await browser.waitUntil(
		async () => Number(await chartPage.getAttribute('data-drawing-count')) === 4,
		{
			timeout: 10_000,
			timeoutMsg: 'Expected Horizontal Line drawing to be created and persisted'
		}
	);

	// Drag the Horizontal Line vertically
	await dragOnCanvas(canvas, 0, 0, 0, -25);

	// Open Horizontal Line Settings via floating toolbar
	const hlineToolbar = await $('[data-testid="horizontal-line-floating-toolbar"]');
	await hlineToolbar.waitForDisplayed({ timeout: 5_000 });
	await hlineToolbar.$('[data-testid="toolbar-settings-btn"]').click();
	const hlineModal = await $('[data-testid="horizontal-line-settings-modal"]');
	await hlineModal.waitForDisplayed({ timeout: 5_000 });

	// Edit style (showPriceLabel) and Price-only Coordinates, then save and apply a Horizontal Line template
	const showPriceToggle = await hlineModal.$('[data-testid="horizontal-line-show-price-label"]');
	await showPriceToggle.click();
	const priceInput = await hlineModal.$('[data-testid="settings-price-1"]');
	await priceInput.setValue('43500');
	await hlineModal.$('[data-testid="settings-apply-coordinates"]').click();

	const templateNameInput = await hlineModal.$('input[aria-label="Drawing Template name"]');
	await templateNameInput.setValue('Support Level');
	await hlineModal.$('button=Save as template').click();
	const savedStatus = await hlineModal.$('p=Drawing Template “Support Level” saved.');
	await savedStatus.waitForDisplayed({ timeout: 10_000 });
	await hlineModal.$('button=Reset defaults').click();
	await hlineModal.$('button=Apply template').click();
	await browser.keys('Escape');
	await browser.waitUntil(async () => !(await hlineModal.isDisplayed()), {
		timeout: 5_000,
		timeoutMsg: 'Expected Horizontal Line settings modal to close on Escape'
	});

	// Lock & unlock the Horizontal Line via floating toolbar
	await hlineToolbar.$('[aria-label="Lock Drawing"]').click();
	await hlineToolbar.$('[aria-label="Unlock Drawing"]').waitForDisplayed({ timeout: 5_000 });
	await hlineToolbar.$('[aria-label="Unlock Drawing"]').click();
	await hlineToolbar.$('[aria-label="Lock Drawing"]').waitForDisplayed({ timeout: 5_000 });

	// Copy & paste the Horizontal Line, then delete the copy so 4 drawings remain
	await browser.execute(() => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
	});
	await browser.keys('Control+c');
	await browser.keys('Control+v');
	await browser.waitUntil(
		async () => Number(await chartPage.getAttribute('data-drawing-count')) === 5,
		{
			timeout: 10_000,
			timeoutMsg: 'Expected Horizontal Line copy to be pasted'
		}
	);
	await hlineToolbar.$('[data-testid="toolbar-delete-btn"]').click();
	await browser.waitUntil(
		async () => Number(await chartPage.getAttribute('data-drawing-count')) === 4,
		{
			timeout: 10_000,
			timeoutMsg: 'Expected pasted Horizontal Line copy to be deleted'
		}
	);

	// Magnet Mode keeps the selected strength across Instrument and Timeframe changes.
	await $('[aria-label="Magnet strength"]').click();
	await $('button=Strong').click();
	assert.equal(await $('[aria-label="Magnet Mode"]').getAttribute('aria-pressed'), 'true');

	// 4. Switch Timeframe to 4H: all 4 BTC/USD drawings remain visible
	await $('button=4H').click();
	await browser.waitUntil(
		async () => (await chartPage.getAttribute('data-loaded-timeframe')) === '4H',
		{ timeout: 15_000, timeoutMsg: 'Expected timeframe switch to 4H' }
	);
	assert.equal(Number(await chartPage.getAttribute('data-drawing-count')), 4);

	// 5. Switch Instrument to ETH/USD: drawings are isolated per Instrument
	await $('[data-testid="instrument-switcher-trigger"]').click();
	const ethOption = await $('button*=ETH/USD');
	await ethOption.waitForDisplayed({ timeout: 15_000 });
	await ethOption.click();
	await browser.waitUntil(
		async () => (await chartPage.getAttribute('data-loaded-instrument')) === 'KRAKEN:ETH/USD',
		{ timeout: 15_000, timeoutMsg: 'Expected instrument switch to ETH/USD' }
	);
	assert.equal(Number(await chartPage.getAttribute('data-drawing-count')), 0);

	assert.equal(await $('[aria-label="Magnet Mode"]').getAttribute('aria-pressed'), 'true');
	await $('[aria-label="Magnet Mode"]').click();
	assert.equal(await $('[aria-label="Magnet Mode"]').getAttribute('aria-pressed'), 'false');

	// 6. Switch back to BTC/USD 1D and wait for preferences.json to persist it before reload/restart
	await $('[data-testid="instrument-switcher-trigger"]').click();
	const btcOption = await $('button[data-testid="instrument-option"]*=BTC/USD');
	await btcOption.waitForDisplayed({ timeout: 15_000 });
	await btcOption.click();
	await $('button=1D').click();
	await browser.waitUntil(
		async () => {
			const inst = await chartPage.getAttribute('data-loaded-instrument');
			const tf = await chartPage.getAttribute('data-loaded-timeframe');
			const count = Number(await chartPage.getAttribute('data-drawing-count'));
			return inst === 'KRAKEN:BTC/USD' && tf === '1D' && count === 4;
		},
		{
			timeout: 15_000,
			timeoutMsg: 'Expected return to KRAKEN:BTC/USD 1D with all 4 drawings'
		}
	);

	const configDir = process.env.TRADINGEYE_E2E_CONFIG_DIR;
	assert.ok(configDir, 'Expected TRADINGEYE_E2E_CONFIG_DIR to be set for isolated desktop E2E');
	const prefsPath = path.join(configDir, 'preferences.json');
	await browser.waitUntil(
		async () => {
			if (!fs.existsSync(prefsPath)) return false;
			try {
				const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
				return (
					raw.version === 1 &&
					raw.preferences?.instrument === 'KRAKEN:BTC/USD' &&
					raw.preferences?.timeframe === '1D' &&
					raw.preferences?.magnetMode?.enabled === false &&
					raw.preferences?.magnetMode?.strength === 'strong'
				);
			} catch {
				return false;
			}
		},
		{
			timeout: 15_000,
			timeoutMsg: 'Expected preferences.json to persist KRAKEN:BTC/USD 1D before WebView reload'
		}
	);

	// 7. Reload the WebView document to verify frontend re-hydrates all 3 drawings from SQLite via IPC
	await browser.refresh();

	const reloadedPage = await $('[data-testid="desktop-chart-page"]');
	await reloadedPage.waitForExist({ timeout: 20_000 });

	await browser.waitUntil(
		async () => {
			const inst = await reloadedPage.getAttribute('data-loaded-instrument');
			const drawingCount = Number(await reloadedPage.getAttribute('data-drawing-count'));
			return inst === 'KRAKEN:BTC/USD' && drawingCount === 4;
		},
		{
			timeout: 20_000,
			timeoutMsg:
				'Expected all 4 BTC/USD drawings (Rectangle, Ray, Fibonacci, Horizontal Line) to re-hydrate from SQLite after WebView reload'
		}
	);
}
