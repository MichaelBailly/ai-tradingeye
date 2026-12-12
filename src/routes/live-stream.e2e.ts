import { expect, test } from '@playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';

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

	const streams: Array<{ tf: string; response: ServerResponse }> = [];
	const krakenConnections: string[] = [];
	const recordKraken = (url: string) => {
		if (/(^|\.)kraken\.com$/.test(new URL(url).hostname)) krakenConnections.push(url);
	};
	page.on('request', (request) => recordKraken(request.url()));
	page.on('websocket', (socket) => recordKraken(socket.url()));
	// A streaming HTTP fixture keeps native EventSource open; route.fulfill buffers and closes bodies.
	const server = createServer((request, response) => {
		response.writeHead(200, {
			'Content-Type': 'text/event-stream',
			'Access-Control-Allow-Origin': '*',
			'Cache-Control': 'no-cache'
		});
		response.write('event: status\ndata: "live"\n\n');
		streams.push({
			tf: new URL(request.url!, 'http://localhost').searchParams.get('tf')!,
			response
		});
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('Missing fixture address');
	const fixtureOrigin = `http://127.0.0.1:${address.port}`;
	try {
		await page.route('**/api/instruments', async (route) => {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({
					instruments: [
						{
							id: 'KRAKEN:BTC/USD',
							provider: 'kraken',
							assetClass: 'crypto',
							exchange: 'KRAKEN',
							symbol: 'BTC/USD',
							displayName: 'BTC/USD',
							base: 'BTC',
							quote: 'USD',
							wireSymbol: 'BTC/USD',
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
						instrument: 'KRAKEN:BTC/USD',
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
					instrument: 'KRAKEN:BTC/USD',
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

		await page.route('**/api/live?**', (route) => {
			const url = new URL(route.request().url());
			return route.continue({ url: `${fixtureOrigin}${url.pathname}${url.search}` });
		});
		const send = (event: string, value: unknown) =>
			streams.at(-1)!.response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);

		await page.goto('/?instrument=KRAKEN:BTC-USD&tf=1D');

		// Both the SSE link and upstream status must be healthy.
		const statusBadge = page.getByTestId('connection-status');
		await expect(statusBadge).toHaveAttribute('data-status', 'live');
		await expect.poll(() => streams.length).toBeGreaterThanOrEqual(1);

		// Switch to 1H (deterministic mocked candles)
		await page.getByTestId('timeframe-btn-1H').click();
		const chartContainer = page.locator('.chart-container');
		await expect(chartContainer).toHaveAttribute('data-timeframe', '1H');

		await expect.poll(() => streams.at(-1)?.tf).toBe('1H');
		send('ohlc', [
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1H',
				volumeMode: 'total',
				openTime: currentHourOpenSec,
				open: 42200,
				high: 43000,
				low: 42100,
				close: 42895.5,
				volume: 28.4
			}
		]);

		await expect(chartContainer).toHaveAttribute('data-last-price', '42,895.5');
		await expect(chartContainer).toHaveAttribute('data-countdown', /^\d{2}:\d{2}$/);

		// Switch to 1M and verify 1D (interval 1440) live rollup
		await page.getByTestId('timeframe-btn-1M').click();
		await expect(chartContainer).toHaveAttribute('data-timeframe', '1M');

		await expect.poll(() => streams.at(-1)?.tf).toBe('1M');
		send('ohlc', [
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1M',
				volumeMode: 'daily',
				openTime: currentDayOpenSec,
				open: 43000,
				high: 46500,
				low: 42900,
				close: 46250.5,
				volume: 110
			}
		]);

		await expect(chartContainer).toHaveAttribute('data-last-price', '46,250.5');

		// Upstream trouble changes the badge without replacing the healthy SSE stream.
		const connected = streams.length;
		send('status', 'reconnecting');
		await expect(statusBadge).toHaveAttribute('data-status', 'reconnecting');
		send('status', 'live');
		await expect(statusBadge).toHaveAttribute('data-status', 'live');
		expect(streams).toHaveLength(connected);
		// Browser-to-server drop also changes status, then reconnects through the same endpoint.
		streams.at(-1)!.response.end();
		await expect(statusBadge).toHaveAttribute('data-status', 'reconnecting');
		await expect.poll(() => streams.length).toBe(connected + 1);
		await expect(statusBadge).toHaveAttribute('data-status', 'live');
		expect(krakenConnections).toEqual([]);
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve, reject) =>
			server.close((error) => (error ? reject(error) : resolve()))
		);
	}
});
