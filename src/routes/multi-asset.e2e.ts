import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';

interface MockUpstreamServer {
	origin: string;
	alpacaAuthHeadersSeen: Array<{ keyId: string | undefined; secret: string | undefined }>;
	close(): Promise<void>;
}

interface SseConnection {
	instrument: string;
	tf: string;
	response: ServerResponse;
}

interface SseFixtureServer {
	origin: string;
	streams: SseConnection[];
	setInitialStatus(status: string): void;
	send(event: string, value: unknown): void;
	close(): Promise<void>;
}

interface PreviewServerHandle {
	origin: string;
	close(): Promise<void>;
}

async function getFreePort(): Promise<number> {
	const server = createNetServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (!address || typeof address === 'string') {
		server.close();
		throw new Error('Unable to allocate ephemeral port');
	}
	const { port } = address;
	await new Promise<void>((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	return port;
}

async function startMockUpstream(): Promise<MockUpstreamServer> {
	const nowSec = Math.floor(Date.now() / 1000);
	const currentDayOpenSec = Math.floor(nowSec / 86400) * 86400;
	const alpacaAuthHeadersSeen: Array<{ keyId: string | undefined; secret: string | undefined }> =
		[];

	const makeKrakenCandles = (basePrice: number) => {
		const tuples: Array<[number, string, string, string, string, string, string, number]> = [];
		for (let i = 4; i >= 0; i -= 1) {
			const openTime = currentDayOpenSec - i * 86400;
			const open = basePrice + (4 - i) * 100;
			const close = open + 80;
			tuples.push([
				openTime,
				open.toFixed(1),
				(close + 40).toFixed(1),
				(open - 30).toFixed(1),
				close.toFixed(1),
				((open + close) / 2).toFixed(1),
				'125.50000000',
				420
			]);
		}
		return {
			tuples,
			last: currentDayOpenSec - 86400
		};
	};

	const makeAlpacaDailyBars = (basePrice: number) => {
		const bars = [];
		// 5 recent weekdays at 04:00 UTC (midnight EDT / 00:00 ET daily bar timestamp)
		for (let i = 4; i >= 0; i -= 1) {
			const ts = new Date((currentDayOpenSec - i * 86400) * 1000).toISOString();
			const open = basePrice + (4 - i) * 2;
			const close = open + 1.25;
			bars.push({
				t: ts,
				o: open,
				h: close + 0.75,
				l: open - 0.5,
				c: close,
				v: 1_250_000
			});
		}
		return bars;
	};

	const makeAlpacaHourlyBars = (basePrice: number) => {
		// Deterministic RTH hours (14:00, 15:00, 16:00, 17:00 UTC = 10:00-13:00 EDT)
		const baseDate = new Date((currentDayOpenSec - 86400) * 1000);
		const yyyy = baseDate.getUTCFullYear();
		const mm = String(baseDate.getUTCMonth() + 1).padStart(2, '0');
		const dd = String(baseDate.getUTCDate()).padStart(2, '0');
		return [14, 15, 16, 17].map((hour, idx) => {
			const open = basePrice + idx * 0.5;
			const close = open + 0.4;
			return {
				t: `${yyyy}-${mm}-${dd}T${String(hour).padStart(2, '0')}:00:00Z`,
				o: open,
				h: close + 0.25,
				l: open - 0.2,
				c: close,
				v: 250_000
			};
		});
	};

	const alpacaBasePrices: Record<string, number> = {
		AAPL: 210,
		'BRK.B': 435,
		SPY: 540,
		NVDA: 120,
		ACME: 18
	};

	const server: Server = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');

		if (url.pathname === '/0/public/AssetPairs') {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify({
					error: [],
					result: {
						XXBTZUSD: {
							altname: 'XBTUSD',
							wsname: 'XBT/USD',
							base: 'XXBT',
							quote: 'ZUSD',
							pair_decimals: 1,
							lot_decimals: 8,
							status: 'online'
						},
						XETHZUSD: {
							altname: 'ETHUSD',
							wsname: 'ETH/USD',
							base: 'XETH',
							quote: 'ZUSD',
							pair_decimals: 2,
							lot_decimals: 8,
							status: 'online'
						},
						SOLUSD: {
							altname: 'SOLUSD',
							wsname: 'SOL/USD',
							base: 'SOL',
							quote: 'USD',
							pair_decimals: 2,
							lot_decimals: 8,
							status: 'online'
						}
					}
				})
			);
			return;
		}

		if (url.pathname === '/0/public/OHLC') {
			const pair = url.searchParams.get('pair') ?? 'BTC/USD';
			const basePrice = pair.startsWith('ETH') ? 3200 : pair.startsWith('SOL') ? 160 : 62000;
			const { tuples, last } = makeKrakenCandles(basePrice);
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify({
					error: [],
					result: {
						[pair]: tuples,
						last
					}
				})
			);
			return;
		}

		if (url.pathname === '/v2/assets') {
			alpacaAuthHeadersSeen.push({
				keyId: req.headers['apca-api-key-id'] as string | undefined,
				secret: req.headers['apca-api-secret-key'] as string | undefined
			});
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify([
					{
						id: 'asset-acme',
						class: 'us_equity',
						exchange: 'NYSE',
						symbol: 'ACME',
						name: 'Acme Widgets Corp.',
						status: 'active',
						tradable: true
					},
					{
						id: 'asset-aapl',
						class: 'us_equity',
						exchange: 'NASDAQ',
						symbol: 'AAPL',
						name: 'Apple Inc.',
						status: 'active',
						tradable: true
					},
					{
						id: 'asset-brkb',
						class: 'us_equity',
						exchange: 'NYSE',
						symbol: 'BRK.B',
						name: 'Berkshire Hathaway Inc. Class B',
						status: 'active',
						tradable: true
					},
					{
						id: 'asset-spy',
						class: 'us_equity',
						exchange: 'ARCA',
						symbol: 'SPY',
						name: 'SPDR S&P 500 ETF Trust',
						status: 'active',
						tradable: true
					},
					{
						id: 'asset-nvda',
						class: 'us_equity',
						exchange: 'NASDAQ',
						symbol: 'NVDA',
						name: 'NVIDIA Corporation',
						status: 'active',
						tradable: true
					}
				])
			);
			return;
		}

		if (url.pathname === '/v2/stocks/bars') {
			alpacaAuthHeadersSeen.push({
				keyId: req.headers['apca-api-key-id'] as string | undefined,
				secret: req.headers['apca-api-secret-key'] as string | undefined
			});
			const symbols = (url.searchParams.get('symbols') ?? 'AAPL').split(',');
			const timeframe = url.searchParams.get('timeframe') ?? '1Day';
			const barsBySymbol: Record<string, ReturnType<typeof makeAlpacaDailyBars>> = {};
			for (const symbol of symbols) {
				const base = alpacaBasePrices[symbol] ?? 100;
				barsBySymbol[symbol] =
					timeframe === '1Hour' || timeframe === '4Hour'
						? makeAlpacaHourlyBars(base)
						: makeAlpacaDailyBars(base);
			}
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify({
					bars: barsBySymbol,
					next_page_token: null
				})
			);
			return;
		}

		if (url.pathname === '/v2/clock') {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify({
					timestamp: new Date().toISOString(),
					is_open: true,
					next_open: new Date(Date.now() + 86_400_000).toISOString(),
					next_close: new Date(Date.now() + 3_600_000).toISOString()
				})
			);
			return;
		}

		res.writeHead(404);
		res.end('Not found');
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('Missing mock upstream address');

	return {
		origin: `http://127.0.0.1:${address.port}`,
		alpacaAuthHeadersSeen,
		async close() {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve()))
			);
		}
	};
}

async function startSseFixture(initialStatus = 'live'): Promise<SseFixtureServer> {
	let currentInitialStatus = initialStatus;
	const streams: SseConnection[] = [];

	const server: Server = createServer((request, response) => {
		const parsed = new URL(request.url ?? '/', 'http://127.0.0.1');
		response.writeHead(200, {
			'Content-Type': 'text/event-stream',
			'Access-Control-Allow-Origin': '*',
			'Cache-Control': 'no-cache'
		});
		response.write(`event: status\ndata: ${JSON.stringify(currentInitialStatus)}\n\n`);
		streams.push({
			instrument: parsed.searchParams.get('instrument') ?? '',
			tf: parsed.searchParams.get('tf') ?? '',
			response
		});
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('Missing SSE fixture address');

	return {
		origin: `http://127.0.0.1:${address.port}`,
		streams,
		setInitialStatus(status: string) {
			currentInitialStatus = status;
		},
		send(event: string, value: unknown) {
			const latest = streams.at(-1);
			if (!latest) throw new Error('No active SSE stream');
			latest.response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
		},
		async close() {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve()))
			);
		}
	};
}

async function startPreviewServer(
	envOverrides: Record<string, string>
): Promise<PreviewServerHandle> {
	const port = await getFreePort();
	const origin = `http://127.0.0.1:${port}`;
	const env: NodeJS.ProcessEnv = {
		...process.env,
		DATABASE_URL: ':memory:',
		...envOverrides
	};
	// Remove Alpaca vars if explicitly cleared via empty string override
	for (const [key, value] of Object.entries(envOverrides)) {
		if (value === '') delete env[key];
	}

	const child: ChildProcess = spawn(
		'./node_modules/.bin/vite',
		['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'],
		{
			env,
			stdio: ['ignore', 'pipe', 'pipe']
		}
	);

	let stderr = '';
	child.stderr?.on('data', (chunk: Buffer) => {
		stderr += chunk.toString();
	});

	const deadline = Date.now() + 20_000;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(`vite preview exited early (${child.exitCode}): ${stderr}`);
		}
		try {
			const res = await fetch(`${origin}/api/instruments`);
			if (res.ok) break;
		} catch {
			// Server still starting
		}
		await new Promise((resolve) => setTimeout(resolve, 150));
	}

	return {
		origin,
		async close() {
			if (child.exitCode === null) {
				child.kill('SIGTERM');
				await Promise.race([
					once(child, 'exit'),
					new Promise((resolve) => setTimeout(resolve, 3_000))
				]);
				if (child.exitCode === null) child.kill('SIGKILL');
			}
		}
	};
}

async function drawRectangleOnChart(page: Page): Promise<void> {
	await page.getByTestId('tool-rectangle').click();
	const canvas = page.getByTestId('candlestick-canvas');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Missing candlestick canvas bounding box');

	await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.65);
}

test('switches between KRAKEN:BTC/USD and NYSE:BRK.B, preserves ?instrument= on reload, and isolates Drawings across Instruments', async ({
	page
}) => {
	const upstream = await startMockUpstream();
	const sse = await startSseFixture('live');
	const preview = await startPreviewServer({
		KRAKEN_API_BASE_URL: upstream.origin,
		ALPACA_API_KEY_ID: 'PK_E2E_TEST',
		ALPACA_API_SECRET_KEY: 'SECRET_E2E_TEST',
		ALPACA_DATA_FEED: 'delayed_sip',
		ALPACA_PAPER: 'true',
		ALPACA_TRADING_BASE_URL: upstream.origin,
		ALPACA_DATA_BASE_URL: upstream.origin
	});

	const directUpstreamCalls: string[] = [];
	const recordDirectUpstream = (url: string) => {
		const hostname = new URL(url).hostname;
		if (/(^|\.)kraken\.com$/.test(hostname) || /(^|\.)alpaca\.markets$/.test(hostname)) {
			directUpstreamCalls.push(url);
		}
	};
	page.on('request', (request) => recordDirectUpstream(request.url()));
	page.on('websocket', (socket) => recordDirectUpstream(socket.url()));

	try {
		await page.route('**/api/live?**', (route) => {
			const url = new URL(route.request().url());
			return route.continue({ url: `${sse.origin}${url.pathname}${url.search}` });
		});

		await page.goto(`${preview.origin}/?instrument=KRAKEN:BTC-USD&tf=1D`);

		const chartContainer = page.locator('.chart-container');
		await expect(page.getByTestId('active-instrument')).toHaveText('KRAKEN:BTC/USD');
		await expect(chartContainer).toHaveAttribute('data-instrument', 'KRAKEN:BTC/USD');
		await expect(chartContainer).toHaveAttribute('data-drawing-count', '0');

		// Create a Rectangle Drawing on KRAKEN:BTC/USD
		await drawRectangleOnChart(page);
		await expect(chartContainer).toHaveAttribute('data-drawing-count', '1');

		// Switch to dotted US Stock NYSE:BRK.B via InstrumentSwitcher
		sse.setInitialStatus('delayed');
		await page.getByTestId('instrument-switcher-trigger').click();
		await page.getByTestId('instrument-search-input').fill('BRK.B');
		await page.locator('[data-testid="instrument-option"][data-instrument="NYSE:BRK.B"]').click();

		await expect(page.getByTestId('active-instrument')).toHaveText('NYSE:BRK.B');
		await expect(chartContainer).toHaveAttribute('data-instrument', 'NYSE:BRK.B');
		await expect(page).toHaveURL(/\?instrument=NYSE(?::|%3A)BRK\.B&tf=1D$/);
		// KRAKEN:BTC/USD drawing must not appear on NYSE:BRK.B
		await expect(chartContainer).toHaveAttribute('data-drawing-count', '0');

		// Create a Rectangle Drawing on NYSE:BRK.B and reload the page
		await drawRectangleOnChart(page);
		await expect(chartContainer).toHaveAttribute('data-drawing-count', '1');

		await page.reload();

		// Dotted Ticker URL, active Instrument, and SQLite-persisted Drawing survive reload
		await expect(page).toHaveURL(/\?instrument=NYSE(?::|%3A)BRK\.B&tf=1D$/);
		await expect(page.getByTestId('active-instrument')).toHaveText('NYSE:BRK.B');
		await expect(chartContainer).toHaveAttribute('data-instrument', 'NYSE:BRK.B');
		await expect(chartContainer).toHaveAttribute('data-drawing-count', '1');

		// Switch back to KRAKEN:BTC/USD and verify its isolated Drawing is intact
		sse.setInitialStatus('live');
		await page.getByTestId('instrument-switcher-trigger').click();
		await page
			.locator('[data-testid="instrument-option"][data-instrument="KRAKEN:BTC/USD"]')
			.click();

		await expect(page).toHaveURL(/\?instrument=KRAKEN(?::|%3A)BTC-USD&tf=1D$/);
		await expect(chartContainer).toHaveAttribute('data-instrument', 'KRAKEN:BTC/USD');
		await expect(chartContainer).toHaveAttribute('data-drawing-count', '1');

		// Server-side Alpaca auth headers were sent; browser never contacted upstream providers directly
		expect(upstream.alpacaAuthHeadersSeen.length).toBeGreaterThan(0);
		expect(upstream.alpacaAuthHeadersSeen[0]).toEqual({
			keyId: 'PK_E2E_TEST',
			secret: 'SECRET_E2E_TEST'
		});
		expect(directUpstreamCalls).toEqual([]);
	} finally {
		await preview.close();
		await sse.close();
		await upstream.close();
	}
});

test('supports All/Crypto/US Stocks filtering, Ticker and company-name search, Delayed 15m / Market Closed badges, countdown suppression, and SSE Forming Candle updates', async ({
	page
}) => {
	const nowSec = Math.floor(Date.now() / 1000);
	const currentDayOpenSec = Math.floor(nowSec / 86400) * 86400;

	const upstream = await startMockUpstream();
	const sse = await startSseFixture('live');
	const preview = await startPreviewServer({
		KRAKEN_API_BASE_URL: upstream.origin,
		ALPACA_API_KEY_ID: 'PK_E2E_TEST',
		ALPACA_API_SECRET_KEY: 'SECRET_E2E_TEST',
		ALPACA_DATA_FEED: 'delayed_sip',
		ALPACA_PAPER: 'true',
		ALPACA_TRADING_BASE_URL: upstream.origin,
		ALPACA_DATA_BASE_URL: upstream.origin
	});

	const directUpstreamCalls: string[] = [];
	const recordDirectUpstream = (url: string) => {
		const hostname = new URL(url).hostname;
		if (/(^|\.)kraken\.com$/.test(hostname) || /(^|\.)alpaca\.markets$/.test(hostname)) {
			directUpstreamCalls.push(url);
		}
	};
	page.on('request', (request) => recordDirectUpstream(request.url()));
	page.on('websocket', (socket) => recordDirectUpstream(socket.url()));

	try {
		await page.route('**/api/live?**', (route) => {
			const url = new URL(route.request().url());
			return route.continue({ url: `${sse.origin}${url.pathname}${url.search}` });
		});

		await page.goto(`${preview.origin}/?instrument=KRAKEN:BTC-USD&tf=1D`);

		const statusBadge = page.getByTestId('connection-status');
		const chartContainer = page.locator('.chart-container');

		await expect(statusBadge).toHaveAttribute('data-status', 'live');
		await expect(statusBadge).toContainText('Live');
		await expect(chartContainer).toHaveAttribute('data-countdown', /^(?:\d{2}:)?\d{2}:\d{2}$/);

		// Open InstrumentSwitcher and verify All / Crypto / US Stocks tabs
		await page.getByTestId('instrument-switcher-trigger').click();
		const options = page.getByTestId('instrument-option');

		// All tab includes both crypto and US equities
		await expect(page.getByTestId('market-tab-all')).toHaveAttribute('aria-selected', 'true');
		await expect(
			page.locator('[data-testid="instrument-option"][data-instrument="KRAKEN:BTC/USD"]')
		).toBeVisible();
		await expect(
			page.locator('[data-testid="instrument-option"][data-instrument="NASDAQ:AAPL"]')
		).toBeVisible();

		// Crypto tab shows only Kraken crypto Pairs
		await page.getByTestId('market-tab-crypto').click();
		await expect(page.getByTestId('market-tab-crypto')).toHaveAttribute('aria-selected', 'true');
		const cryptoIds = await options.evaluateAll((els) =>
			els.map((el) => el.getAttribute('data-instrument'))
		);
		expect(cryptoIds.length).toBeGreaterThan(0);
		expect(cryptoIds.every((id) => id?.startsWith('KRAKEN:'))).toBe(true);

		// US Stocks tab shows only US equities, with popular tickers ranked before ACME
		await page.getByTestId('market-tab-us_equity').click();
		await expect(page.getByTestId('market-tab-us_equity')).toHaveAttribute('aria-selected', 'true');
		const stockIds = await options.evaluateAll((els) =>
			els.map((el) => el.getAttribute('data-instrument'))
		);
		expect(stockIds).toContain('ARCA:SPY');
		expect(stockIds).toContain('NASDAQ:AAPL');
		expect(stockIds).toContain('NYSE:ACME');
		expect(stockIds.every((id) => !id?.startsWith('KRAKEN:'))).toBe(true);
		expect(stockIds.indexOf('ARCA:SPY')).toBeLessThan(stockIds.indexOf('NYSE:ACME'));
		expect(stockIds.indexOf('NASDAQ:AAPL')).toBeLessThan(stockIds.indexOf('NYSE:ACME'));

		// Search by company name ("Apple") finds NASDAQ:AAPL
		const searchInput = page.getByTestId('instrument-search-input');
		await searchInput.fill('Apple');
		await expect(options).toHaveCount(1);
		await expect(options.first()).toHaveAttribute('data-instrument', 'NASDAQ:AAPL');

		// Search by dotted Ticker ("BRK.B") finds NYSE:BRK.B
		await searchInput.fill('BRK.B');
		await expect(options).toHaveCount(1);
		await expect(options.first()).toHaveAttribute('data-instrument', 'NYSE:BRK.B');

		// Select NASDAQ:AAPL via company-name search with Delayed 15m status
		sse.setInitialStatus('delayed');
		await searchInput.fill('Apple');
		await page.locator('[data-testid="instrument-option"][data-instrument="NASDAQ:AAPL"]').click();

		await expect(chartContainer).toHaveAttribute('data-instrument', 'NASDAQ:AAPL');
		await expect.poll(() => sse.streams.at(-1)?.instrument).toBe('NASDAQ:AAPL');
		await expect(statusBadge).toHaveAttribute('data-status', 'delayed');
		await expect(statusBadge).toContainText('Delayed 15m');
		await expect(chartContainer).toHaveAttribute('data-countdown', /^(?:\d{2}:)?\d{2}:\d{2}$/);

		// Push a delayed SSE Forming Candle update for NASDAQ:AAPL
		sse.send('ohlc', [
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: currentDayOpenSec,
				open: 218.0,
				high: 224.5,
				low: 217.25,
				close: 223.45,
				volume: 1_845_000
			}
		]);
		await expect(chartContainer).toHaveAttribute('data-last-price', '223.45');

		// Monthly live totals match history despite different month-start timestamps.
		const now = new Date();
		const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000;
		const nextMonthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) / 1000;
		await page.route('**/api/candles**', (route) => {
			if (new URL(route.request().url()).searchParams.get('tf') !== '1M') return route.fallback();
			return route.fulfill({
				json: {
					instrument: 'NASDAQ:AAPL',
					timeframe: '1M',
					stale: false,
					candles: [
						{
							openTime: monthStart + 5 * 3600,
							open: 210,
							high: 225,
							low: 205,
							close: 223.45,
							volume: 120,
							isClosed: false
						}
					]
				}
			});
		});
		await page.getByTestId('timeframe-btn-1M').click();
		await expect(chartContainer).toHaveAttribute('data-timeframe', '1M');
		await expect.poll(() => sse.streams.at(-1)?.tf).toBe('1M');
		const volume = page.getByTestId('legend-volume');
		const monthly = {
			instrument: 'NASDAQ:AAPL',
			timeframe: '1M',
			volumeMode: 'total',
			openTime: monthStart,
			open: 220,
			high: 224,
			low: 219,
			close: 222,
			volume: 50,
			partialVolume: true
		};
		sse.send('ohlc', [monthly]);
		await expect(chartContainer).toHaveAttribute('data-last-price', '222.00');
		await expect(volume).toHaveText('120');
		sse.send('ohlc', [
			{ ...monthly, openTime: nextMonthStart, partialVolume: false, volume: 120, close: 224 }
		]);
		await expect(chartContainer).toHaveAttribute('data-last-price', '224.00');
		await expect(volume).toHaveText('120');
		sse.send('ohlc', [
			{ ...monthly, openTime: nextMonthStart, partialVolume: false, volume: 90, close: 223 }
		]);
		await expect(chartContainer).toHaveAttribute('data-last-price', '223.00');
		await expect(volume).toHaveText('90');
		await page.getByTestId('timeframe-btn-1D').click();
		await expect(chartContainer).toHaveAttribute('data-timeframe', '1D');
		await expect.poll(() => sse.streams.at(-1)?.tf).toBe('1D');

		// Market Closed status renders "Market Closed" badge and suppresses countdown
		sse.send('status', 'market_closed');
		await expect(statusBadge).toHaveAttribute('data-status', 'market_closed');
		await expect(statusBadge).toContainText('Market Closed');
		await expect(chartContainer).toHaveAttribute('data-countdown', '');

		// Returning to delayed restores countdown
		sse.send('status', 'delayed');
		await expect(statusBadge).toHaveAttribute('data-status', 'delayed');
		await expect(chartContainer).toHaveAttribute('data-countdown', /^(?:\d{2}:)?\d{2}:\d{2}$/);

		expect(directUpstreamCalls).toEqual([]);
	} finally {
		await preview.close();
		await sse.close();
		await upstream.close();
	}
});

test('zero-config startup without Alpaca credentials keeps Kraken crypto operational and disables US Stocks with a configuration hint', async ({
	page
}) => {
	const nowSec = Math.floor(Date.now() / 1000);
	const currentDayOpenSec = Math.floor(nowSec / 86400) * 86400;

	const upstream = await startMockUpstream();
	const sse = await startSseFixture('live');
	const preview = await startPreviewServer({
		KRAKEN_API_BASE_URL: upstream.origin,
		ALPACA_API_KEY_ID: '',
		ALPACA_API_SECRET_KEY: ''
	});

	const directUpstreamCalls: string[] = [];
	const recordDirectUpstream = (url: string) => {
		const hostname = new URL(url).hostname;
		if (/(^|\.)kraken\.com$/.test(hostname) || /(^|\.)alpaca\.markets$/.test(hostname)) {
			directUpstreamCalls.push(url);
		}
	};
	page.on('request', (request) => recordDirectUpstream(request.url()));
	page.on('websocket', (socket) => recordDirectUpstream(socket.url()));

	try {
		await page.route('**/api/live?**', (route) => {
			const url = new URL(route.request().url());
			return route.continue({ url: `${sse.origin}${url.pathname}${url.search}` });
		});

		await page.goto(`${preview.origin}/?instrument=KRAKEN:BTC-USD&tf=1D`);

		const chartContainer = page.locator('.chart-container');
		const statusBadge = page.getByTestId('connection-status');

		await expect(page.getByTestId('active-instrument')).toHaveText('KRAKEN:BTC/USD');
		await expect(chartContainer).toHaveAttribute('data-instrument', 'KRAKEN:BTC/USD');
		await expect(statusBadge).toHaveAttribute('data-status', 'live');

		// Open InstrumentSwitcher: US Stocks tab is disabled with a clear configuration hint
		await page.getByTestId('instrument-switcher-trigger').click();
		const usStocksTab = page.getByTestId('market-tab-us_equity');
		await expect(usStocksTab).toBeDisabled();

		const configHint = page.getByTestId('us-stocks-config-hint');
		await expect(configHint).toBeVisible();
		await expect(configHint).toContainText('ALPACA_API_KEY_ID');
		await expect(configHint).toContainText('ALPACA_API_SECRET_KEY');

		// Only Kraken crypto Pairs are listed and switching to KRAKEN:ETH/USD works normally
		const optionIds = await page
			.getByTestId('instrument-option')
			.evaluateAll((els) => els.map((el) => el.getAttribute('data-instrument')));
		expect(optionIds).toContain('KRAKEN:BTC/USD');
		expect(optionIds).toContain('KRAKEN:ETH/USD');
		expect(optionIds.every((id) => id?.startsWith('KRAKEN:'))).toBe(true);

		await page
			.locator('[data-testid="instrument-option"][data-instrument="KRAKEN:ETH/USD"]')
			.click();
		await expect(page).toHaveURL(/\?instrument=KRAKEN(?::|%3A)ETH-USD&tf=1D$/);
		await expect(chartContainer).toHaveAttribute('data-instrument', 'KRAKEN:ETH/USD');
		await expect.poll(() => sse.streams.at(-1)?.instrument).toBe('KRAKEN:ETH-USD');

		sse.send('ohlc', [
			{
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: currentDayOpenSec,
				open: 3600,
				high: 3750,
				low: 3580,
				close: 3712.45,
				volume: 420.5
			}
		]);
		await expect(chartContainer).toHaveAttribute('data-last-price', '3,712.45');

		// No server-side Alpaca requests were attempted and no direct browser calls occurred
		expect(upstream.alpacaAuthHeadersSeen).toEqual([]);
		expect(directUpstreamCalls).toEqual([]);
	} finally {
		await preview.close();
		await sse.close();
		await upstream.close();
	}
});

test('creates, styles, templates, reloads and deletes a Ray with validated coordinates', async ({
	page
}) => {
	const upstream = await startMockUpstream();
	const sse = await startSseFixture();
	const preview = await startPreviewServer({ KRAKEN_API_BASE_URL: upstream.origin });
	try {
		await page.route('**/api/live?**', (route) => {
			const url = new URL(route.request().url());
			return route.continue({ url: `${sse.origin}${url.pathname}${url.search}` });
		});
		await page.goto(`${preview.origin}/?instrument=KRAKEN:BTC-USD&tf=1D`);
		const chart = page.locator('.chart-container');
		await expect(chart).toHaveAttribute('data-drawing-count', '0');
		await page.getByRole('button', { name: 'Ray tool', exact: true }).click();
		const canvas = page.getByTestId('candlestick-canvas');
		const box = await canvas.boundingBox();
		if (!box) throw new Error('Missing chart canvas');
		const x1 = box.x + box.width * 0.3;
		const x2 = box.x + box.width * 0.6;
		const y = box.y + box.height * 0.4;
		// A click alone has no direction and must not create a Ray.
		await page.mouse.click(x1, y);
		await expect(chart).toHaveAttribute('data-drawing-count', '0');
		await page.mouse.move(x1, y);
		await page.mouse.down();
		await page.mouse.move(x2, y, { steps: 4 });
		const createdResponse = page.waitForResponse(
			(response) =>
				response.url().endsWith('/api/drawings') && response.request().method() === 'POST'
		);
		await page.mouse.up();
		const created = (await (await createdResponse).json()) as {
			id: string;
			points: { time: number; price: number }[];
		};
		await expect(chart).toHaveAttribute('data-drawing-count', '1');
		await expect(page.getByTestId('tool-pointer')).toHaveAttribute('aria-pressed', 'true');
		// The extension past the direction point must be selectable.
		await page.mouse.click(x2 + 40, y);
		await page.getByRole('button', { name: 'Ray Settings', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Ray Settings' });
		await dialog
			.getByRole('group', { name: 'Line width', exact: true })
			.getByRole('button', { name: '3px', exact: true })
			.click();
		await dialog.getByRole('button', { name: 'Dashed', exact: true }).click();
		await dialog
			.getByRole('textbox', { name: 'Drawing Template name', exact: true })
			.fill('Ray projection');
		await dialog.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect(
			dialog.getByRole('combobox', { name: 'Drawing Template', exact: true })
		).toContainText('Ray projection');
		await dialog.getByRole('button', { name: 'Solid', exact: true }).click();
		await dialog.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Dashed', exact: true })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		const originPrice = dialog.getByRole('textbox', { name: 'Origin price', exact: true });
		const directionPrice = dialog.getByRole('textbox', {
			name: 'Direction point price',
			exact: true
		});
		const originTime = dialog.getByRole('textbox', { name: 'Origin time', exact: true });
		const directionTime = dialog.getByRole('textbox', {
			name: 'Direction point time',
			exact: true
		});
		await directionPrice.fill(await originPrice.inputValue());
		await directionTime.fill(await originTime.inputValue());
		await dialog.getByRole('button', { name: 'Apply Coordinates', exact: true }).click();
		await expect(
			dialog.getByText('Ray Origin and Direction point must be different.', { exact: true })
		).toBeVisible();
		await dialog.getByRole('button', { name: 'Close settings', exact: true }).click();
		const saved = async () => {
			const response = await page.request.get(
				`${preview.origin}/api/drawings?instrument=KRAKEN:BTC-USD`
			);
			return (
				(await response.json()) as { drawings: { id: string; style: unknown; points: unknown }[] }
			).drawings;
		};
		await expect
			.poll(async () => (await saved())[0].style)
			.toEqual({ color: '#2962ff', opacity: 1, lineWidth: 3, lineStyle: 'dashed' });
		expect((await saved())[0].points).toEqual(created.points);
		await page.reload();
		await expect(chart).toHaveAttribute('data-drawing-count', '1');
		await page.mouse.click(x2 + 40, y);
		await page.getByRole('button', { name: 'Ray Settings', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Dashed', exact: true })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await expect(dialog.getByRole('button', { name: '3px', exact: true })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await dialog.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page.getByRole('button', { name: 'Delete Ray', exact: true }).click();
		await expect(chart).toHaveAttribute('data-drawing-count', '0');
		await expect.poll(saved).toEqual([]);
	} finally {
		await preview.close();
		await sse.close();
		await upstream.close();
	}
});
