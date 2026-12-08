import { expect, test, type WebSocketRoute } from '@playwright/test';

test('streams live Forming Candle updates, rolls 1D into 1M, displays countdown, and reconnects on disconnect', async ({
	page
}) => {
	const nowSec = Math.floor(Date.now() / 1000);
	const currentHourOpenSec = Math.floor(nowSec / 3600) * 3600;
	const currentDayOpenSec = Math.floor(nowSec / 86400) * 86400;
	const nowDate = new Date(nowSec * 1000);
	const currentMonthOpenSec = Math.floor(
		Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1) / 1000
	);

	const wsRoutes: WebSocketRoute[] = [];
	const receivedMessages: Array<Record<string, unknown>> = [];

	await page.route('**/api/pairs', async (route) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				pairs: [
					{
						id: 'XXBTZUSD',
						displayName: 'BTC/USD',
						base: 'BTC',
						quote: 'USD',
						wsSymbol: 'BTC/USD',
						priceDecimals: 1,
						volumeDecimals: 8
					}
				],
				stale: false,
				syncedAt: Date.now()
			})
		});
	});

	await page.route('**/api/candles**', async (route) => {
		const url = new URL(route.request().url());
		const tf = url.searchParams.get('tf') ?? '1D';

		if (tf === '1H') {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					pair: 'BTC/USD',
					timeframe: '1H',
					stale: false,
					candles: [
						{
							openTime: currentHourOpenSec - 3600,
							open: 42000,
							high: 42400,
							low: 41900,
							close: 42200,
							volume: 55,
							isClosed: true
						},
						{
							openTime: currentHourOpenSec,
							open: 42200,
							high: 42500,
							low: 42100,
							close: 42300,
							volume: 12,
							isClosed: false
						}
					]
				})
			});
			return;
		}

		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				pair: 'BTC/USD',
				timeframe: '1M',
				stale: false,
				candles: [
					{
						openTime: currentMonthOpenSec,
						open: 41000,
						high: 44000,
						low: 40500,
						close: 43000,
						volume: 1200,
						isClosed: false
					}
				]
			})
		});
	});

	await page.routeWebSocket('wss://ws.kraken.com/v2', (ws) => {
		wsRoutes.push(ws);
		ws.onMessage((message) => {
			if (typeof message === 'string') {
				try {
					receivedMessages.push(JSON.parse(message) as Record<string, unknown>);
				} catch {
					// ignore non-JSON
				}
			}
		});
	});

	await page.goto('/?pair=BTC-USD&tf=1D');

	// Wait for live WebSocket connection
	const statusBadge = page.getByTestId('connection-status');
	await expect(statusBadge).toHaveAttribute('data-status', 'live');
	await expect.poll(() => wsRoutes.length).toBeGreaterThanOrEqual(1);

	// Switch to 1H (deterministic mocked candles)
	await page.getByTestId('timeframe-btn-1H').click();
	const chartContainer = page.locator('.chart-container');
	await expect(chartContainer).toHaveAttribute('data-timeframe', '1H');

	// Wait for 1H (interval 60) subscribe frame
	await expect
		.poll(() =>
			receivedMessages.some((msg) => {
				const params = msg.params as Record<string, unknown> | undefined;
				return msg.method === 'subscribe' && params?.interval === 60;
			})
		)
		.toBe(true);

	// Push live 1H Forming Candle update via mocked Kraken WS
	const currentHourIso = new Date(currentHourOpenSec * 1000).toISOString();
	wsRoutes[0].send(
		JSON.stringify({
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 60,
					interval_begin: currentHourIso,
					open: 42200,
					high: 43000,
					low: 42100,
					close: 42895.5,
					volume: 28.4
				}
			]
		})
	);

	await expect(chartContainer).toHaveAttribute('data-last-price', '42,895.5');
	await expect(chartContainer).toHaveAttribute('data-countdown', /^\d{2}:\d{2}$/);

	// Switch to 1M and verify 1D (interval 1440) live rollup
	await page.getByTestId('timeframe-btn-1M').click();
	await expect(chartContainer).toHaveAttribute('data-timeframe', '1M');

	await expect
		.poll(
			() =>
				receivedMessages.filter((msg) => {
					const params = msg.params as Record<string, unknown> | undefined;
					return msg.method === 'subscribe' && params?.interval === 1440;
				}).length
		)
		.toBeGreaterThanOrEqual(2);

	const currentDayIso = new Date(currentDayOpenSec * 1000).toISOString();
	wsRoutes[0].send(
		JSON.stringify({
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 1440,
					interval_begin: currentDayIso,
					open: 43000,
					high: 46500,
					low: 42900,
					close: 46250.5,
					volume: 110
				}
			]
		})
	);

	await expect(chartContainer).toHaveAttribute('data-last-price', '46,250.5');

	// Drop the mocked socket -> transitions to reconnecting, then auto-reconnects to live
	await wsRoutes[0].close();
	await expect(statusBadge).toHaveAttribute('data-status', 'reconnecting');

	await expect.poll(() => wsRoutes.length, { timeout: 10000 }).toBeGreaterThanOrEqual(2);
	await expect(statusBadge).toHaveAttribute('data-status', 'live');
});
