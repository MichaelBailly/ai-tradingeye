import crypto from 'node:crypto';
import http from 'node:http';

const DAY_SECONDS = 86_400;
const BASE_TIME = 1_704_067_200; // 2024-01-01T00:00:00Z
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const FAKE_ASSET_PAIRS = {
	XBTUSDT: {
		altname: 'XBTUSDT',
		wsname: 'XBT/USDT',
		base: 'XXBT',
		quote: 'USDT',
		pair_decimals: 1,
		lot_decimals: 8,
		status: 'online'
	},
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

function buildKrakenOhlc(pair, intervalMinutes, formingOverride = null) {
	const basePrice = pair.startsWith('ETH') ? 2300 : pair.startsWith('SOL') ? 110 : 42000;
	const stepSeconds = intervalMinutes * 60;

	if (intervalMinutes === 1440) {
		// Span Jan + Feb 2024 so 1M rollup produces 2 distinct UTC calendar months.
		const rows = [
			makeOhlcTuple(BASE_TIME, basePrice),
			makeOhlcTuple(BASE_TIME + DAY_SECONDS, basePrice * 1.01),
			makeOhlcTuple(BASE_TIME + 31 * DAY_SECONDS, basePrice * 1.05),
			formingOverride ?? makeOhlcTuple(BASE_TIME + 32 * DAY_SECONDS, basePrice * 1.06)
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

function encodeWsFrame(opcode, payloadBuffer) {
	const len = payloadBuffer.length;
	let header;
	if (len < 126) {
		header = Buffer.alloc(2);
		header[0] = 0x80 | (opcode & 0x0f);
		header[1] = len;
	} else if (len < 65536) {
		header = Buffer.alloc(4);
		header[0] = 0x80 | (opcode & 0x0f);
		header[1] = 126;
		header.writeUInt16BE(len, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x80 | (opcode & 0x0f);
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(len), 2);
	}
	return Buffer.concat([header, payloadBuffer]);
}

function readJsonBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			if (chunks.length === 0) {
				resolve({});
				return;
			}
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
			} catch (err) {
				reject(err);
			}
		});
		req.on('error', reject);
	});
}

const FAKE_ALPACA_ASSETS = [
	{
		id: 'aapl-1',
		class: 'us_equity',
		exchange: 'NASDAQ',
		symbol: 'AAPL',
		name: 'Apple Inc.',
		status: 'active',
		tradable: true
	},
	{
		id: 'spy-1',
		class: 'us_equity',
		exchange: 'ARCA',
		symbol: 'SPY',
		name: 'SPDR S&P 500 ETF Trust',
		status: 'active',
		tradable: true
	}
];

function buildAlpacaBars(symbol, timeframe) {
	const basePrice = symbol === 'SPY' ? 500 : 190;
	if (timeframe === '1Hour' || timeframe === '4Hour') {
		return {
			bars: {
				[symbol]: [
					{
						t: '2025-01-21T15:00:00Z',
						o: basePrice,
						h: basePrice + 2,
						l: basePrice - 1,
						c: basePrice + 1.5,
						v: 50000
					},
					{
						t: '2025-01-21T16:00:00Z',
						o: basePrice + 1.5,
						h: basePrice + 3,
						l: basePrice + 1,
						c: basePrice + 2.5,
						v: 60000
					}
				]
			},
			next_page_token: null
		};
	}
	if (timeframe === '1Week') {
		return {
			bars: {
				[symbol]: [
					{
						t: '2025-01-13T05:00:00Z',
						o: basePrice,
						h: basePrice + 4,
						l: basePrice - 2,
						c: basePrice + 2,
						v: 500000
					},
					{
						t: '2025-01-20T05:00:00Z',
						o: basePrice + 2,
						h: basePrice + 6,
						l: basePrice + 1,
						c: basePrice + 5,
						v: 400000
					}
				]
			},
			next_page_token: null
		};
	}
	if (timeframe === '1Month') {
		return {
			bars: {
				[symbol]: [
					{
						t: '2024-12-01T05:00:00Z',
						o: basePrice - 5,
						h: basePrice + 2,
						l: basePrice - 6,
						c: basePrice,
						v: 1200000
					},
					{
						t: '2025-01-01T05:00:00Z',
						o: basePrice,
						h: basePrice + 6,
						l: basePrice - 2,
						c: basePrice + 5,
						v: 900000
					}
				]
			},
			next_page_token: null
		};
	}
	return {
		bars: {
			[symbol]: [
				{
					t: '2025-01-20T05:00:00Z',
					o: basePrice,
					h: basePrice + 3,
					l: basePrice - 1,
					c: basePrice + 2,
					v: 150000
				},
				{
					t: '2025-01-21T05:00:00Z',
					o: basePrice + 2,
					h: basePrice + 5,
					l: basePrice + 1,
					c: basePrice + 4,
					v: 180000
				}
			]
		},
		next_page_token: null
	};
}

/**
 * Deterministic local fake Data Provider server (REST + Kraken WS v2 + Alpaca WS v2) for isolated desktop E2E runs.
 * Binds to 127.0.0.1:0 so parallel runs never collide and zero public network calls occur.
 */
export async function startFakeProviderServer({ denseCandles = false } = {}) {
	const wsClients = new Set();
	const okxClients = new Set();
	let okxHistory, okxFrame;
	let okxRequests = 0;
	let totalConnections = 0;
	let krakenOhlcRequests = 0;
	let krakenExtraDailyRow = null;
	const subscriptions = [];
	const unsubscriptions = [];

	const alpacaWsClients = new Set();
	let alpacaTotalConnections = 0;
	let alpacaBarsRequests = 0;
	let alpacaAssetsRequests = 0;
	const alpacaConnectedFeeds = [];
	const alpacaConfirmed = {
		bars: new Set(),
		updatedBars: new Set(),
		dailyBars: new Set()
	};
	let alpacaClockState = {
		isOpen: true,
		error: false,
		nextOpenOffsetMs: 3_600_000,
		nextCloseOffsetMs: 3_600_000
	};
	let alpacaControlConfig = {
		rejectFeeds: [],
		rejectKeys: [],
		iexCloseOverride: null
	};

	const history = { mode: '', held: 0, cancelled: 0, cursors: [] };
	let okxMode = 'online';
	let modeHost, recentHost;
	let gate;
	const server = http.createServer(async (req, res) => {
		const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
		const pathname = parsedUrl.pathname;
		res.setHeader('content-type', 'application/json');

		if (pathname === '/health') {
			res.writeHead(200);
			res.end(JSON.stringify({ ok: true }));
			return;
		}

		if (pathname === '/control/ws/state' && req.method === 'GET') {
			res.writeHead(200);
			res.end(
				JSON.stringify({
					connections: totalConnections,
					activeConnections: wsClients.size,
					ohlcRequests: krakenOhlcRequests,
					subscriptions,
					unsubscriptions
				})
			);
			return;
		}

		if (pathname === '/control/kraken/ohlc-extra' && req.method === 'POST') {
			try {
				const body = await readJsonBody(req);
				krakenExtraDailyRow = Array.isArray(body.row) ? body.row : null;
				res.writeHead(200);
				res.end(JSON.stringify({ ok: true, hasExtra: krakenExtraDailyRow !== null }));
			} catch {
				res.writeHead(400);
				res.end(JSON.stringify({ error: 'invalid_json' }));
			}
			return;
		}

		if (pathname === '/control/ws/push' && req.method === 'POST') {
			try {
				const body = await readJsonBody(req);
				const serialized = JSON.stringify(body);
				for (const client of wsClients) {
					client.sendText(serialized);
				}
				res.writeHead(200);
				res.end(JSON.stringify({ delivered: wsClients.size }));
			} catch {
				res.writeHead(400);
				res.end(JSON.stringify({ error: 'invalid_json' }));
			}
			return;
		}

		if (pathname === '/control/ws/disconnect' && req.method === 'POST') {
			const closed = wsClients.size;
			for (const client of [...wsClients]) {
				client.close();
			}
			res.writeHead(200);
			res.end(JSON.stringify({ closed }));
			return;
		}

		const okxPath = pathname.startsWith('/okx/') ? pathname.slice(pathname.indexOf('/', 5)) : '';
		if (pathname === '/control/okx/mode') {
			({ mode: okxMode, host: modeHost } = await readJsonBody(req));
			gate?.resolve();
			gate = okxMode === 'hold' ? Promise.withResolvers() : null;
			res.end('{}');
			return;
		}
		const okxHost = pathname.split('/')[2];
		const regionalMode = !modeHost || modeHost === okxHost ? okxMode : 'online';
		if (pathname.startsWith('/okx/')) {
			if (pathname.endsWith('/instruments')) await gate?.promise;
			if (regionalMode === 'offline') {
				res.writeHead(503);
				res.end('{}');
				return;
			}
		}
		if (pathname === '/control/okx/history') {
			if (req.method === 'POST') history.mode = parsedUrl.searchParams.get('mode');
			res.end(JSON.stringify(history));
			return;
		}
		if (history.mode === 'offline' && okxPath.startsWith('/api/v5/market/')) {
			res.writeHead(503);
			res.end('{}');
			return;
		}
		if (okxPath === '/api/v5/market/history-candles') {
			const data = [];
			if (history.mode && parsedUrl.searchParams.get('bar') === '1H') {
				const after = Number(parsedUrl.searchParams.get('after'));
				history.cursors.push({ host: pathname.split('/')[2], after });
				if (after === (BASE_TIME - 3600) * 1000 && history.mode === 'hold') {
					history.held++;
					res.on('close', () => {
						history.cancelled++;
					});
					return;
				}
				if (after > (BASE_TIME - 7200) * 1000)
					data.push([
						String(after - 3600000),
						'53000',
						'54000',
						'52000',
						'53100',
						'1',
						'53100',
						'53100',
						'1'
					]);
			}
			res.end(JSON.stringify({ code: '0', data }));
			return;
		}
		if (pathname === '/control/okx/live') {
			if (req.method === 'POST') {
				const body = await readJsonBody(req);
				if ('history' in body) okxHistory = body.history;
				if ('frame' in body) okxFrame = body.frame;
				for (const client of okxClients) {
					if (body.disconnect) client.close();
					else if (body.frame) client.sendText(JSON.stringify(body.frame));
				}
			}
			res.end(
				JSON.stringify({
					subscriptions: [...okxClients].map((c) => c.arg),
					requests: okxRequests,
					recentHost,
					sockets: [...okxClients].map((c) => c.host)
				})
			);
			return;
		}
		if (okxPath === '/api/v5/public/instruments') {
			res.end(
				JSON.stringify({
					code: '0',
					data: [
						{
							instType: 'SPOT',
							state: regionalMode === 'delisted' ? 'suspend' : 'live',
							instId: 'BTC-USDT',
							baseCcy: 'BTC',
							quoteCcy: 'USDT',
							tickSz: '0.25',
							lotSz: '0.00000001'
						}
					]
				})
			);
			return;
		}
		if (
			okxPath === '/api/v5/market/candles' &&
			parsedUrl.searchParams.get('instId') === 'BTC-USDT'
		) {
			recentHost = okxHost;
			const bar = parsedUrl.searchParams.get('bar');
			if (bar === '1H' && okxHistory) {
				okxRequests++;
				res.end(JSON.stringify({ code: '0', data: okxHistory }));
				return;
			}
			const data = Array.from({ length: 6 }, (_, i) => {
				const time =
					bar === '1Mutc'
						? Date.UTC(2024, i, 1)
						: (BASE_TIME + i * { '1H': 3600, '4H': 14400, '1Dutc': 86400, '1Wutc': 604800 }[bar]) *
							1000;
				return [
					String(time),
					'53000',
					'54000',
					'52000',
					pathname.startsWith('/okx/eea/') ? '53555.75' : '53123.25',
					'12.5',
					'664000',
					'664000',
					i === 5 ? '0' : '1'
				];
			});
			res.end(JSON.stringify({ code: '0', data: data.reverse() }));
			return;
		}
		if (pathname === '/kraken/0/public/AssetPairs') {
			res.writeHead(200);
			res.end(JSON.stringify({ error: [], result: FAKE_ASSET_PAIRS }));
			return;
		}

		if (pathname === '/kraken/0/public/OHLC') {
			krakenOhlcRequests += 1;
			const pair = parsedUrl.searchParams.get('pair') || 'BTC/USD';
			const interval = Number(parsedUrl.searchParams.get('interval') || '1440');
			res.writeHead(200);
			res.end(
				JSON.stringify({
					error: [],
					result: denseCandles
						? (() => {
								const step = interval * 60;
								const last = Math.floor(Date.now() / 1000 / step) * step;
								const rows = Array.from({ length: 720 }, (_, i) => {
									const open = 42000 + Math.sin(i / 9) * 1800 + i * 5;
									const close = open + Math.sin(i * 2.3) * 350;
									return [
										last - (719 - i) * step,
										String(open),
										String(Math.max(open, close) + 200),
										String(Math.min(open, close) - 200),
										String(close),
										String(close),
										String(50 + (i % 53) * 5),
										100
									];
								});
								return { [pair]: rows, last };
							})()
						: buildKrakenOhlc(pair, interval, krakenExtraDailyRow)
				})
			);
			return;
		}

		if (pathname.startsWith('/kraken/')) {
			res.writeHead(200);
			res.end(JSON.stringify({ error: [], result: {} }));
			return;
		}

		if (pathname === '/control/alpaca/clock' && req.method === 'POST') {
			try {
				const body = await readJsonBody(req);
				alpacaClockState = {
					...alpacaClockState,
					...body
				};
				res.writeHead(200);
				res.end(JSON.stringify(alpacaClockState));
			} catch {
				res.writeHead(400);
				res.end(JSON.stringify({ error: 'invalid_json' }));
			}
			return;
		}

		if (pathname === '/control/alpaca/config' && req.method === 'POST') {
			try {
				const body = await readJsonBody(req);
				alpacaControlConfig = {
					...alpacaControlConfig,
					...body
				};
				res.writeHead(200);
				res.end(JSON.stringify(alpacaControlConfig));
			} catch {
				res.writeHead(400);
				res.end(JSON.stringify({ error: 'invalid_json' }));
			}
			return;
		}

		if (pathname === '/control/alpaca/ws/state' && req.method === 'GET') {
			res.writeHead(200);
			res.end(
				JSON.stringify({
					connections: alpacaTotalConnections,
					activeConnections: alpacaWsClients.size,
					barsRequests: alpacaBarsRequests,
					assetsRequests: alpacaAssetsRequests,
					feeds: alpacaConnectedFeeds,
					bars: [...alpacaConfirmed.bars],
					updatedBars: [...alpacaConfirmed.updatedBars],
					dailyBars: [...alpacaConfirmed.dailyBars]
				})
			);
			return;
		}

		if (pathname === '/control/alpaca/ws/push' && req.method === 'POST') {
			try {
				const body = await readJsonBody(req);
				const serialized = JSON.stringify(body);
				for (const client of alpacaWsClients) {
					client.sendText(serialized);
				}
				res.writeHead(200);
				res.end(JSON.stringify({ delivered: alpacaWsClients.size }));
			} catch {
				res.writeHead(400);
				res.end(JSON.stringify({ error: 'invalid_json' }));
			}
			return;
		}

		if (pathname === '/alpaca/v2/account') {
			const keyId = String(req.headers['apca-api-key-id'] ?? '');
			if (alpacaControlConfig.rejectKeys.includes(keyId)) {
				res.writeHead(401);
				res.end(JSON.stringify({ message: `forbidden ${keyId}` }));
				return;
			}
			res.writeHead(200);
			res.end(JSON.stringify({ id: 'fake-alpaca-account', status: 'ACTIVE' }));
			return;
		}

		if (pathname === '/alpaca/v2/assets') {
			alpacaAssetsRequests += 1;
			res.writeHead(200);
			res.end(JSON.stringify(FAKE_ALPACA_ASSETS));
			return;
		}

		if (pathname === '/alpaca/v2/clock') {
			if (alpacaClockState.error) {
				res.writeHead(503);
				res.end(JSON.stringify({ message: 'Clock service unavailable' }));
				return;
			}
			const nowMs = Date.now();
			res.writeHead(200);
			res.end(
				JSON.stringify({
					timestamp: new Date(nowMs).toISOString(),
					is_open: Boolean(alpacaClockState.isOpen),
					next_open: new Date(nowMs + alpacaClockState.nextOpenOffsetMs).toISOString(),
					next_close: new Date(nowMs + alpacaClockState.nextCloseOffsetMs).toISOString()
				})
			);
			return;
		}

		if (pathname === '/alpaca/v2/stocks/bars') {
			const symbol = parsedUrl.searchParams.get('symbols') || 'AAPL';
			const timeframe = parsedUrl.searchParams.get('timeframe') || '1Day';
			const feed = parsedUrl.searchParams.get('feed') || 'sip';
			const hasEnd = parsedUrl.searchParams.has('end');
			const logicalFeed = feed === 'sip' && hasEnd ? 'delayed_sip' : feed;
			if (alpacaControlConfig.rejectFeeds.includes(logicalFeed)) {
				res.writeHead(403);
				res.end(JSON.stringify({ message: `subscription does not permit ${logicalFeed}` }));
				return;
			}
			alpacaBarsRequests += 1;
			const payload = buildAlpacaBars(symbol, timeframe);
			if (logicalFeed === 'iex' && typeof alpacaControlConfig.iexCloseOverride === 'number') {
				const list = payload.bars[symbol];
				if (Array.isArray(list) && list.length > 0) {
					list[list.length - 1] = {
						...list[list.length - 1],
						c: alpacaControlConfig.iexCloseOverride,
						h: Math.max(list[list.length - 1].h, alpacaControlConfig.iexCloseOverride)
					};
				}
			}
			res.writeHead(200);
			res.end(JSON.stringify(payload));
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

	server.on('upgrade', (req, socket) => {
		const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
		const isKraken = parsedUrl.pathname === '/kraken/ws';
		const isAlpaca = parsedUrl.pathname.startsWith('/alpaca/ws/');
		const isOkx = parsedUrl.pathname === '/okx/ws';
		if (!isKraken && !isAlpaca && !isOkx) {
			socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
			socket.destroy();
			return;
		}

		const key = req.headers['sec-websocket-key'];
		if (typeof key !== 'string' || !key) {
			socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
			socket.destroy();
			return;
		}

		const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');

		socket.write(
			[
				'HTTP/1.1 101 Switching Protocols',
				'Upgrade: websocket',
				'Connection: Upgrade',
				`Sec-WebSocket-Accept: ${accept}`,
				'\r\n'
			].join('\r\n')
		);

		if (isKraken) {
			totalConnections += 1;
		} else if (isAlpaca) {
			alpacaTotalConnections += 1;
			alpacaConnectedFeeds.push(parsedUrl.pathname.replace('/alpaca/ws/', ''));
			alpacaConfirmed.bars.clear();
			alpacaConfirmed.updatedBars.clear();
			alpacaConfirmed.dailyBars.clear();
		}

		let buffer = Buffer.alloc(0);
		let closed = false;

		const clientSet = isKraken ? wsClients : isOkx ? okxClients : alpacaWsClients;
		const client = {
			host: parsedUrl.searchParams.get('host'),
			sendText(text) {
				if (closed || socket.destroyed) return;
				socket.write(encodeWsFrame(0x1, Buffer.from(text, 'utf8')));
			},
			close() {
				if (closed) return;
				closed = true;
				clientSet.delete(client);
				if (!socket.destroyed) {
					try {
						socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
					} catch {
						// Ignore write errors on already-closing sockets.
					}
					socket.destroy();
				}
			}
		};

		clientSet.add(client);
		if (isAlpaca) {
			client.sendText(JSON.stringify([{ T: 'success', msg: 'connected' }]));
		}

		socket.on('data', (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			while (buffer.length >= 2) {
				const opcode = buffer[0] & 0x0f;
				const masked = (buffer[1] & 0x80) !== 0;
				let payloadLen = buffer[1] & 0x7f;
				let offset = 2;

				if (payloadLen === 126) {
					if (buffer.length < offset + 2) return;
					payloadLen = buffer.readUInt16BE(offset);
					offset += 2;
				} else if (payloadLen === 127) {
					if (buffer.length < offset + 8) return;
					payloadLen = Number(buffer.readBigUInt64BE(offset));
					offset += 8;
				}

				const maskStart = offset;
				if (masked) offset += 4;
				if (buffer.length < offset + payloadLen) return;

				const maskKey = masked ? buffer.subarray(maskStart, maskStart + 4) : null;
				const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
				buffer = buffer.subarray(offset + payloadLen);

				if (maskKey) {
					for (let i = 0; i < payload.length; i += 1) {
						payload[i] ^= maskKey[i % 4];
					}
				}

				if (opcode === 0x8) {
					client.close();
					return;
				}
				if (opcode === 0x9) {
					if (!socket.destroyed) {
						socket.write(encodeWsFrame(0xa, payload));
					}
					continue;
				}
				if (opcode === 0x1) {
					try {
						if (isOkx && payload.toString() === 'ping') {
							client.sendText('pong');
							continue;
						}
						const msg = JSON.parse(payload.toString('utf8'));
						if (isOkx && msg.op === 'subscribe') {
							client.arg = msg.args[0];
							client.sendText(JSON.stringify({ event: 'subscribe', arg: client.arg }));
							if (okxFrame) client.sendText(JSON.stringify(okxFrame));
						}
						if (isKraken) {
							if (msg.method === 'subscribe' && msg.params?.channel === 'ohlc') {
								subscriptions.push({
									reqId: msg.req_id,
									symbol: msg.params.symbol,
									interval: msg.params.interval,
									snapshot: msg.params.snapshot
								});
								client.sendText(
									JSON.stringify({
										method: 'subscribe',
										req_id: msg.req_id,
										success: true,
										result: {
											channel: 'ohlc',
											symbol: msg.params.symbol?.[0],
											interval: msg.params.interval
										}
									})
								);
							} else if (msg.method === 'unsubscribe' && msg.params?.channel === 'ohlc') {
								unsubscriptions.push({
									symbol: msg.params.symbol,
									interval: msg.params.interval
								});
							}
						} else if (isAlpaca) {
							if (msg.action === 'auth') {
								client.sendText(JSON.stringify([{ T: 'success', msg: 'authenticated' }]));
							} else if (msg.action === 'subscribe' || msg.action === 'unsubscribe') {
								const apply = (field) => {
									const list = Array.isArray(msg[field]) ? msg[field] : [];
									for (const sym of list) {
										if (msg.action === 'subscribe') {
											alpacaConfirmed[field].add(sym);
										} else {
											alpacaConfirmed[field].delete(sym);
										}
									}
								};
								apply('bars');
								apply('updatedBars');
								apply('dailyBars');
								client.sendText(
									JSON.stringify([
										{
											T: 'subscription',
											bars: [...alpacaConfirmed.bars],
											updatedBars: [...alpacaConfirmed.updatedBars],
											dailyBars: [...alpacaConfirmed.dailyBars]
										}
									])
								);
							}
						}
					} catch {
						// Ignore non-JSON client frames.
					}
				}
			}
		});

		socket.on('close', () => {
			closed = true;
			clientSet.delete(client);
		});
		socket.on('error', () => {
			closed = true;
			clientSet.delete(client);
		});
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
		controlBaseUrl: `${baseUrl}/control`,
		krakenBaseUrl: `${baseUrl}/kraken`,
		krakenWsUrl: `ws://127.0.0.1:${port}/kraken/ws`,
		alpacaBaseUrl: `${baseUrl}/alpaca`,
		alpacaWsUrl: `ws://127.0.0.1:${port}/alpaca/ws`,
		close: () =>
			new Promise((resolve) => {
				for (const client of [...wsClients, ...alpacaWsClients, ...okxClients]) {
					client.close();
				}
				server.close(() => resolve());
			})
	};
}
