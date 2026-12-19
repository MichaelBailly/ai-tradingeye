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

describe('Desktop Drawings persistence via Rust IPC and SQLite', () => {
	it('creates Rectangle, Ray, and Fibonacci Retracement drawings, isolates per Instrument, and restores them after app restart', async () => {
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

		// Magnet Mode keeps the selected strength across Instrument and Timeframe changes.
		await $('[aria-label="Magnet strength"]').click();
		await $('button=Strong').click();
		assert.equal(await $('[aria-label="Magnet Mode"]').getAttribute('aria-pressed'), 'true');

		// 4. Switch Timeframe to 4H: all 3 BTC/USD drawings remain visible
		await $('button=4H').click();
		await browser.waitUntil(
			async () => (await chartPage.getAttribute('data-loaded-timeframe')) === '4H',
			{ timeout: 15_000, timeoutMsg: 'Expected timeframe switch to 4H' }
		);
		assert.equal(Number(await chartPage.getAttribute('data-drawing-count')), 3);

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
				return inst === 'KRAKEN:BTC/USD' && tf === '1D' && count === 3;
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected return to KRAKEN:BTC/USD 1D with all 3 drawings'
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
				return inst === 'KRAKEN:BTC/USD' && drawingCount === 3;
			},
			{
				timeout: 20_000,
				timeoutMsg:
					'Expected all 3 BTC/USD drawings (Rectangle, Ray, Fibonacci) to re-hydrate from SQLite after WebView reload'
			}
		);
	});
});
