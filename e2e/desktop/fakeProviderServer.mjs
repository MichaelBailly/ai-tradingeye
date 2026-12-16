import http from 'node:http';

const DAY_SECONDS = 86_400;
const BASE_TIME = 1_704_067_200; // 2024-01-01T00:00:00Z

const FAKE_ASSET_PAIRS = {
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
};

function makeOhlcTuple(openTime, basePrice, volume = '125.5') {
	return [
		openTime,
		basePrice.toFixed(2),
		(basePrice * 1.02).toFixed(2),
		(basePrice * 0.98).toFixed(2),
		(basePrice * 1.01).toFixed(2),
		(basePrice * 1.005).toFixed(2),
		volume,
		420
	];
}

function buildKrakenOhlc(pair, intervalMinutes) {
	const basePrice = pair.startsWith('ETH') ? 2300 : pair.startsWith('SOL') ? 110 : 42000;
	const stepSeconds = intervalMinutes * 60;

	if (intervalMinutes === 1440) {
		// Span Jan + Feb 2024 so 1M rollup produces 2 distinct UTC calendar months.
		const rows = [
			makeOhlcTuple(BASE_TIME, basePrice),
			makeOhlcTuple(BASE_TIME + DAY_SECONDS, basePrice * 1.01),
			makeOhlcTuple(BASE_TIME + 31 * DAY_SECONDS, basePrice * 1.05),
			makeOhlcTuple(BASE_TIME + 32 * DAY_SECONDS, basePrice * 1.06)
		];
		return {
			[pair]: rows,
			last: BASE_TIME + 31 * DAY_SECONDS
		};
	}

	const rows = Array.from({ length: 6 }, (_, idx) =>
		makeOhlcTuple(BASE_TIME + idx * stepSeconds, basePrice + idx * 10)
	);
	return {
		[pair]: rows,
		last: BASE_TIME + 4 * stepSeconds
	};
}

/**
 * Deterministic local fake Data Provider server for isolated desktop E2E runs.
 * Binds to 127.0.0.1:0 so parallel runs never collide and zero public network calls occur.
 */
export async function startFakeProviderServer() {
	const server = http.createServer((req, res) => {
		const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
		const pathname = parsedUrl.pathname;
		res.setHeader('content-type', 'application/json');

		if (pathname === '/health') {
			res.writeHead(200);
			res.end(JSON.stringify({ ok: true }));
			return;
		}

		if (pathname === '/kraken/0/public/AssetPairs') {
			res.writeHead(200);
			res.end(JSON.stringify({ error: [], result: FAKE_ASSET_PAIRS }));
			return;
		}

		if (pathname === '/kraken/0/public/OHLC') {
			const pair = parsedUrl.searchParams.get('pair') || 'BTC/USD';
			const interval = Number(parsedUrl.searchParams.get('interval') || '1440');
			res.writeHead(200);
			res.end(JSON.stringify({ error: [], result: buildKrakenOhlc(pair, interval) }));
			return;
		}

		if (pathname.startsWith('/kraken/')) {
			res.writeHead(200);
			res.end(JSON.stringify({ error: [], result: {} }));
			return;
		}

		if (pathname.startsWith('/alpaca/')) {
			res.writeHead(200);
			res.end(JSON.stringify({ bars: {} }));
			return;
		}

		res.writeHead(404);
		res.end(JSON.stringify({ error: 'not_found' }));
	});

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});

	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	const baseUrl = `http://127.0.0.1:${port}`;

	return {
		port,
		baseUrl,
		krakenBaseUrl: `${baseUrl}/kraken`,
		alpacaBaseUrl: `${baseUrl}/alpaca`,
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
			})
	};
}
