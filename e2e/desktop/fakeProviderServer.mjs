import crypto from 'node:crypto';
import http from 'node:http';

const DAY_SECONDS = 86_400;
const BASE_TIME = 1_704_067_200; // 2024-01-01T00:00:00Z
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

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

/**
 * Deterministic local fake Data Provider server (REST + Kraken WS v2) for isolated desktop E2E runs.
 * Binds to 127.0.0.1:0 so parallel runs never collide and zero public network calls occur.
 */
export async function startFakeProviderServer() {
	const wsClients = new Set();
	let totalConnections = 0;
	const subscriptions = [];
	const unsubscriptions = [];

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
					subscriptions,
					unsubscriptions
				})
			);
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

	server.on('upgrade', (req, socket) => {
		const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (parsedUrl.pathname !== '/kraken/ws') {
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

		totalConnections += 1;

		let buffer = Buffer.alloc(0);
		let closed = false;

		const client = {
			sendText(text) {
				if (closed || socket.destroyed) return;
				socket.write(encodeWsFrame(0x1, Buffer.from(text, 'utf8')));
			},
			close() {
				if (closed) return;
				closed = true;
				wsClients.delete(client);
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

		wsClients.add(client);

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
						const msg = JSON.parse(payload.toString('utf8'));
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
					} catch {
						// Ignore non-JSON client frames.
					}
				}
			}
		});

		socket.on('close', () => {
			closed = true;
			wsClients.delete(client);
		});
		socket.on('error', () => {
			closed = true;
			wsClients.delete(client);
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
		close: () =>
			new Promise((resolve) => {
				for (const client of [...wsClients]) {
					client.close();
				}
				server.close(() => resolve());
			})
	};
}
