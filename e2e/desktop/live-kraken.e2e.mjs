import assert from 'node:assert/strict';
import process from 'node:process';

async function getWsState(controlBaseUrl) {
	const res = await fetch(`${controlBaseUrl}/ws/state`);
	assert.equal(res.status, 200);
	return res.json();
}

async function pushWsFrame(controlBaseUrl, payload) {
	const res = await fetch(`${controlBaseUrl}/ws/push`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(payload)
	});
	assert.equal(res.status, 200);
	return res.json();
}

async function disconnectWs(controlBaseUrl) {
	const res = await fetch(`${controlBaseUrl}/ws/disconnect`, { method: 'POST' });
	assert.equal(res.status, 200);
	return res.json();
}

describe('Desktop Kraken live Forming Candles via Rust single-owner hub', () => {
	it('delivers live Forming Candles, handles 1W/1M daily contributions, recovers across WS drops, and unsubscribes on teardown', async () => {
		const controlBaseUrl = process.env.TRADINGEYE_E2E_CONTROL_URL;
		assert.ok(controlBaseUrl, 'Expected TRADINGEYE_E2E_CONTROL_URL to be set');

		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		const statusBadge = await $('[data-testid="connection-status"]');
		await statusBadge.waitForExist({ timeout: 20_000 });

		// Wait for initial BTC/USD 1D history AND live WebSocket connection.
		await browser.waitUntil(
			async () => {
				const inst = await chartPage.getAttribute('data-loaded-instrument');
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const count = Number(await chartPage.getAttribute('data-candle-count'));
				const status = await statusBadge.getAttribute('data-status');
				return inst === 'KRAKEN:BTC/USD' && tf === '1D' && count === 4 && status === 'live';
			},
			{
				timeout: 20_000,
				timeoutMsg: 'Expected BTC/USD 1D candles to load and live status badge to reach live'
			}
		);

		const initialWsState = await getWsState(controlBaseUrl);
		assert.ok(
			initialWsState.subscriptions.some(
				(sub) =>
					Array.isArray(sub.symbol) &&
					sub.symbol.includes('BTC/USD') &&
					sub.interval === 1440 &&
					sub.snapshot === true
			),
			`Expected BTC/USD 1440 snapshot subscription, got ${JSON.stringify(initialWsState.subscriptions)}`
		);

		// Push a live forming-candle update for the latest 1D candle (2024-02-02T00:00:00Z).
		await pushWsFrame(controlBaseUrl, {
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 1440,
					interval_begin: '2024-02-02T00:00:00Z',
					open: 44520.0,
					high: 46500.0,
					low: 43629.6,
					close: 46123.4,
					volume: 200.5
				}
			]
		});

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-latest-close')) === 46123.4,
			{
				timeout: 15_000,
				timeoutMsg: 'Expected live 1D Forming Candle close (46123.4) to render on chart'
			}
		);

		// Weekly history and daily live contributions share Monday UTC boundaries.
		await (await $('button=1W')).click();
		await browser.waitUntil(
			async () =>
				(await chartPage.getAttribute('data-loaded-timeframe')) === '1W' &&
				Number(await chartPage.getAttribute('data-candle-count')) === 2,
			{ timeout: 15_000, timeoutMsg: 'Expected two Monday UTC weekly rollups' }
		);
		const weekly = await browser.execute(async () =>
			window.__TAURI__.core.invoke('load_candles', {
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1W'
			})
		);
		assert.deepEqual(
			weekly.candles.map((candle) => candle.openTime),
			[Date.UTC(2024, 0, 1) / 1000, Date.UTC(2024, 0, 29) / 1000]
		);
		await pushWsFrame(controlBaseUrl, {
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 1440,
					interval_begin: '2024-02-02T00:00:00Z',
					open: 44520.0,
					high: 46800.0,
					low: 43629.6,
					close: 46444.1,
					volume: 210.5
				}
			]
		});
		await browser.waitUntil(
			async () =>
				Number(await chartPage.getAttribute('data-latest-close')) === 46444.1 &&
				Number(await chartPage.getAttribute('data-candle-count')) === 2,
			{
				timeout: 15_000,
				timeoutMsg: 'Expected Friday live update to remain in Monday weekly candle'
			}
		);
		const weeklyWsState = await getWsState(controlBaseUrl);
		assert.ok(weeklyWsState.subscriptions.every((sub) => sub.interval !== 10080));

		// Switch to 1M and verify daily-to-monthly live contribution updates the monthly Forming Candle.
		const tf1mBtn = await $('button=1M');
		await tf1mBtn.click();
		await browser.waitUntil(
			async () => {
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const count = Number(await chartPage.getAttribute('data-candle-count'));
				const status = await statusBadge.getAttribute('data-status');
				return tf === '1M' && count === 2 && status === 'live';
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected 1M monthly chart to load and stay live'
			}
		);

		await pushWsFrame(controlBaseUrl, {
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 1440,
					interval_begin: '2024-02-02T00:00:00Z',
					open: 44520.0,
					high: 46800.0,
					low: 43629.6,
					close: 46555.2,
					volume: 215.5
				}
			]
		});

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-latest-close')) === 46555.2,
			{
				timeout: 15_000,
				timeoutMsg: 'Expected live 1M Forming Candle close (46555.2) via daily contribution'
			}
		);

		// Force-disconnect the upstream fake WebSocket and verify reconnect + return to live.
		const connectionsBeforeDrop = (await getWsState(controlBaseUrl)).connections;
		await disconnectWs(controlBaseUrl);

		await browser.waitUntil(
			async () => {
				const wsState = await getWsState(controlBaseUrl);
				const status = await statusBadge.getAttribute('data-status');
				return wsState.connections > connectionsBeforeDrop && status === 'live';
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected Rust Kraken live hub to reconnect and restore live status'
			}
		);

		// Switch to 4H (interval 240) and verify the old 1440 channel unsubscribes after the 5s idle grace.
		const tf4hBtn = await $('button=4H');
		await tf4hBtn.click();
		await browser.waitUntil(
			async () => (await chartPage.getAttribute('data-loaded-timeframe')) === '4H',
			{ timeout: 15_000, timeoutMsg: 'Expected 4H timeframe to load' }
		);

		await browser.waitUntil(
			async () => {
				const wsState = await getWsState(controlBaseUrl);
				return wsState.unsubscriptions.some(
					(unsub) =>
						Array.isArray(unsub.symbol) &&
						unsub.symbol.includes('BTC/USD') &&
						unsub.interval === 1440
				);
			},
			{
				timeout: 15_000,
				timeoutMsg: 'Expected old BTC/USD 1440 channel to unsubscribe after 5s idle grace'
			}
		);

		// Switch back to 1D and reload the WebView to exercise page-load teardown and restore default BTC/USD 1D state.
		const tf1dBtn = await $('button=1D');
		await tf1dBtn.click();
		await browser.waitUntil(
			async () => (await chartPage.getAttribute('data-loaded-timeframe')) === '1D',
			{ timeout: 15_000, timeoutMsg: 'Expected switch back to 1D before reload' }
		);
		// Allow debounced preferences save to flush 1D before refreshing the WebView.
		await browser.pause(600);
		await browser.refresh();
		const reloadedPage = await $('[data-testid="desktop-chart-page"]');
		await reloadedPage.waitForExist({ timeout: 20_000 });
		await browser.waitUntil(
			async () => {
				const inst = await reloadedPage.getAttribute('data-loaded-instrument');
				const tf = await reloadedPage.getAttribute('data-loaded-timeframe');
				const count = Number(await reloadedPage.getAttribute('data-candle-count'));
				return inst === 'KRAKEN:BTC/USD' && tf === '1D' && count === 4;
			},
			{
				timeout: 20_000,
				timeoutMsg: 'Expected reload to restore default KRAKEN:BTC/USD 1D chart'
			}
		);
	});
});
