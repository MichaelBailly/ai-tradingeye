import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

describe('Desktop Kraken historical browsing via Rust IPC', () => {
	it('initializes local SQLite storage, loads BTC/USD history, switches timeframes (including 1M rollup), and switches pairs via Rust IPC', async () => {
		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		const dataDir = process.env.TRADINGEYE_E2E_DATA_DIR;
		assert.ok(dataDir, 'Expected TRADINGEYE_E2E_DATA_DIR to be set for isolated desktop E2E');
		const dbPath = path.join(dataDir, 'tradingeye.db');
		assert.equal(
			fs.existsSync(dbPath),
			true,
			`Expected SQLite database to be initialized at ${dbPath}`
		);

		// Wait for initial BTC/USD 1D historical candles to load from the fake Kraken REST server
		await browser.waitUntil(
			async () => {
				const inst = await chartPage.getAttribute('data-loaded-instrument');
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const count = Number(await chartPage.getAttribute('data-candle-count'));
				return inst === 'KRAKEN:BTC/USD' && tf === '1D' && count === 4;
			},
			{
				timeout: 20_000,
				timeoutMsg: 'Expected initial KRAKEN:BTC/USD 1D candles to load via Rust IPC'
			}
		);

		// Switch to 4H timeframe
		const tf4hBtn = await $('button=4H');
		await tf4hBtn.click();
		await browser.waitUntil(
			async () => {
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const count = Number(await chartPage.getAttribute('data-candle-count'));
				return tf === '4H' && count === 6;
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected 4H candles to load via Rust IPC'
			}
		);

		// Switch to 1M timeframe (synthesized from 1D candles into 2 UTC calendar months)
		const tf1mBtn = await $('button=1M');
		await tf1mBtn.click();
		await browser.waitUntil(
			async () => {
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const count = Number(await chartPage.getAttribute('data-candle-count'));
				return tf === '1M' && count === 2;
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected 1M monthly rollup candles to load via Rust IPC'
			}
		);

		// Open InstrumentSwitcher (lazy list_instruments IPC) and select ETH/USD
		const switcherBtn = await $('[data-testid="instrument-switcher-trigger"]');
		await switcherBtn.click();

		const ethOption = await $('button*=ETH/USD');
		await ethOption.waitForDisplayed({ timeout: 15_000 });
		await ethOption.click();

		await browser.waitUntil(
			async () => {
				const inst = await chartPage.getAttribute('data-loaded-instrument');
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const count = Number(await chartPage.getAttribute('data-candle-count'));
				return inst === 'KRAKEN:ETH/USD' && tf === '1M' && count === 2;
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected KRAKEN:ETH/USD 1M candles to load via Rust IPC'
			}
		);

		// Toggle UTC timezone and Log price scale, then verify preferences persist to app-config JSON
		const utcBtn = await $('[data-testid="tz-utc"]');
		await utcBtn.click();
		const logBtn = await $('[data-testid="toggle-log"]');
		await logBtn.click();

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
						raw.preferences?.instrument === 'KRAKEN:ETH/USD' &&
						raw.preferences?.timeframe === '1M' &&
						raw.preferences?.timezone === 'utc' &&
						raw.preferences?.priceScale?.mode === 'log'
					);
				} catch {
					return false;
				}
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected preferences.json to persist ETH/USD 1M UTC Log preferences'
			}
		);

		// Reload the desktop WebView (full document restart) and verify preferences restore before display
		await browser.refresh();
		const reloadedChart = await $('[data-testid="desktop-chart-page"]');
		await reloadedChart.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => {
				const inst = await reloadedChart.getAttribute('data-loaded-instrument');
				const tf = await reloadedChart.getAttribute('data-loaded-timeframe');
				const count = Number(await reloadedChart.getAttribute('data-candle-count'));
				return inst === 'KRAKEN:ETH/USD' && tf === '1M' && count === 2;
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected KRAKEN:ETH/USD 1M to be restored after restart'
			}
		);

		const restoredUtc = await $('[data-testid="tz-utc"]');
		assert.equal(await restoredUtc.getAttribute('aria-pressed'), 'true');
		const restoredLog = await $('[data-testid="toggle-log"]');
		assert.equal(await restoredLog.getAttribute('aria-pressed'), 'true');
	});
});
