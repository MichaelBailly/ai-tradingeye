import assert from 'node:assert/strict';
import process from 'node:process';

const BASE_TIME = 1_704_067_200; // 2024-01-01T00:00:00Z
const DAY_SECONDS = 86_400;

async function getWsState(controlBaseUrl) {
	const res = await fetch(`${controlBaseUrl}/ws/state`);
	assert.equal(res.status, 200);
	return res.json();
}

async function setKrakenExtraDailyRow(controlBaseUrl, row) {
	const res = await fetch(`${controlBaseUrl}/kraken/ohlc-extra`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ row })
	});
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

describe('Desktop history repair before resuming live updates', () => {
	it('repairs historical gap after established upstream reconnect and resume without refreshing on visibilitychange alone', async () => {
		const controlBaseUrl = process.env.TRADINGEYE_E2E_CONTROL_URL;
		assert.ok(controlBaseUrl, 'Expected TRADINGEYE_E2E_CONTROL_URL to be set');

		try {
			await setKrakenExtraDailyRow(controlBaseUrl, null);

			const chartPage = await $('[data-testid="desktop-chart-page"]');
			await chartPage.waitForExist({ timeout: 20_000 });

			const statusBadge = await $('[data-testid="connection-status"]');
			await statusBadge.waitForExist({ timeout: 20_000 });

			// Wait for initial BTC/USD 1D history AND live status.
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
					timeoutMsg: 'Expected BTC/USD 1D candles and live status before disconnect'
				}
			);

			const beforeDrop = await getWsState(controlBaseUrl);

			// Update the forming daily candle (2024-02-02T00:00:00Z, close 48200.0) in the fake REST server
			// so this value can ONLY appear if history is repaired via REST after the WS reconnects.
			const formingTime = BASE_TIME + 32 * DAY_SECONDS;
			await setKrakenExtraDailyRow(controlBaseUrl, [
				formingTime,
				'47500.00',
				'48500.00',
				'47200.00',
				'48200.00',
				'48000.00',
				'310.0',
				500
			]);

			// Drop the established Kraken WS connection.
			await disconnectWs(controlBaseUrl);

			// Expect Rust hub to reconnect, frontend to repair history via REST, render 48200, and resume live!
			let lastObserved = {};
			try {
				await browser.waitUntil(
					async () => {
						const wsState = await getWsState(controlBaseUrl);
						const close = Number(await chartPage.getAttribute('data-latest-close'));
						const status = await statusBadge.getAttribute('data-status');
						lastObserved = {
							connections: wsState.connections,
							beforeConnections: beforeDrop.connections,
							ohlcRequests: wsState.ohlcRequests,
							beforeOhlcRequests: beforeDrop.ohlcRequests,
							close,
							status
						};
						return (
							wsState.connections > beforeDrop.connections &&
							wsState.ohlcRequests > beforeDrop.ohlcRequests &&
							close === 48200 &&
							status === 'live'
						);
					},
					{
						timeout: 20_000
					}
				);
			} catch (err) {
				throw new Error(
					`Expected established upstream reconnect to repair history via REST (close=48200) and resume live; lastObserved=${JSON.stringify(lastObserved)}`,
					{ cause: err }
				);
			}

			// Confirm live updates apply on the fresh post-repair token.
			await pushWsFrame(controlBaseUrl, {
				channel: 'ohlc',
				type: 'update',
				data: [
					{
						symbol: 'BTC/USD',
						interval: 1440,
						interval_begin: '2024-02-02T00:00:00Z',
						open: 47500.0,
						high: 49100.0,
						low: 47200.0,
						close: 48999.5,
						volume: 350.0
					}
				]
			});

			await browser.waitUntil(
				async () => Number(await chartPage.getAttribute('data-latest-close')) === 48999.5,
				{
					timeout: 15_000,
					timeoutMsg: 'Expected post-repair live Forming Candle update (48999.5) to apply'
				}
			);

			// Minimization/visibilitychange alone must NOT trigger a REST history refresh.
			const beforeVisibility = await getWsState(controlBaseUrl);
			await browser.execute(() => {
				document.dispatchEvent(new Event('visibilitychange'));
			});
			await browser.pause(400);
			const afterVisibility = await getWsState(controlBaseUrl);
			assert.equal(
				afterVisibility.ohlcRequests,
				beforeVisibility.ohlcRequests,
				'Expected visibilitychange alone not to trigger a history refresh'
			);

			// Network restoration (online event) triggers history repair and resumes live.
			await browser.execute(() => {
				window.dispatchEvent(new Event('online'));
			});
			await browser.waitUntil(
				async () => {
					const wsState = await getWsState(controlBaseUrl);
					const status = await statusBadge.getAttribute('data-status');
					return wsState.ohlcRequests > afterVisibility.ohlcRequests && status === 'live';
				},
				{
					timeout: 15_000,
					timeoutMsg: 'Expected online event to trigger history repair and resume live'
				}
			);
		} finally {
			await setKrakenExtraDailyRow(controlBaseUrl, null);
		}
	});
});
