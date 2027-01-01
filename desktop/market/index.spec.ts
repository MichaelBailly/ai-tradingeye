import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import type { LiveFrame } from '#lib/ipc/types.ts';
import { openDatabase } from '../database.ts';
import { createMarket } from './index.ts';

const instrument = 'KRAKEN:BTC/USD';
const subscription = { id: 'a', generation: 1 };
const selection = { instrument, timeframe: '1W' as const, subscription };

function setup() {
	const db = openDatabase(':memory:');
	const send = vi.fn<(frame: LiveFrame) => void>();
	const fetch = vi.fn<typeof globalThis.fetch>();
	const socket = Object.assign(new EventTarget(), {
		readyState: 1,
		send: vi.fn<(data: string) => void>(),
		close: vi.fn()
	});
	const market = createMarket(
		db,
		() => ({ keyId: 'test', secretKey: 'private', feed: 'iex', paper: true }),
		send,
		{ fetch, krakenWebSocketFactory: () => socket, okxWebSocketFactory: () => socket }
	);
	function push(count: number) {
		const update = {
			symbol: 'BTC/USD',
			interval: 1440,
			interval_begin: '2024-01-15T00:00:00Z',
			open: 3,
			high: 5,
			low: 2,
			close: 4,
			volume: 11
		};
		socket.dispatchEvent(
			new MessageEvent('message', {
				data: JSON.stringify({ channel: 'ohlc', type: 'update', data: Array(count).fill(update) })
			})
		);
	}
	return { db, market, send, socket, push, fetch };
}
let ctx: ReturnType<typeof setup>;
beforeEach(() => {
	vi.useFakeTimers();
	ctx = setup();
});
afterEach(() => {
	ctx.market.dispose();
	ctx.db.close();
	vi.useRealTimers();
});

it('limits delivery to one outstanding frame, preserving daily Kraken contributions to Monday weeks', async () => {
	const { market, socket, send, push } = ctx;
	await market.subscribeLive(selection);
	socket.dispatchEvent(new Event('open'));
	expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({ params: { interval: 1440 } });
	push(40);
	expect(send).toHaveBeenCalledTimes(1);
	await market.ackLive({ subscription, sequence: 1 });
	expect(send.mock.calls[1][0].records).toHaveLength(32);
	expect(send.mock.calls[1][0].records[1]).toMatchObject({
		kind: 'ohlc',
		update: { timeframe: '1W', volumeMode: 'daily', volume: 11 }
	});
	await market.ackLive({ subscription, sequence: 2 });
	expect(send.mock.calls[2][0].records).toHaveLength(9);
});

it('rejects obsolete tokens, ignores old unsubscribe and releases the active socket on reset', async () => {
	const { market, socket } = ctx;
	const next = { id: 'b', generation: 2 };
	await market.subscribeLive(selection);
	await market.subscribeLive({ ...selection, subscription: next });
	await expect(market.subscribeLive(selection)).rejects.toMatchObject({
		code: 'subscription_superseded'
	});
	await market.unsubscribeLive({ subscription });
	expect(await market.ackLive({ subscription: next, sequence: 1 })).toEqual({
		state: 'active'
	});
	market.reset();
	expect(socket.close).toHaveBeenCalledTimes(1);
	expect(await market.ackLive({ subscription: next, sequence: 1 })).toEqual({
		state: 'expired'
	});
	await expect(market.subscribeLive(selection)).resolves.toEqual({ subscription });
});

it.each(['overflow', 'ack_timeout', 'delivery_failure'])(
	'requires resync on %s',
	async (reason) => {
		const { market, push, send } = ctx;
		if (reason === 'delivery_failure')
			send.mockImplementationOnce(() => {
				throw Error('disposed');
			});
		await market.subscribeLive(selection);
		if (reason === 'overflow') push(257);
		if (reason === 'ack_timeout') vi.advanceTimersByTime(30000);
		expect(await market.ackLive({ subscription, sequence: 1 })).toEqual({
			state: 'resync_required',
			reason
		});
	}
);

it('expires abandoned subscriptions after the last acknowledged frame', async () => {
	await ctx.market.subscribeLive(selection);
	await ctx.market.ackLive({ subscription, sequence: 1 });
	vi.advanceTimersByTime(60000);
	expect(await ctx.market.ackLive({ subscription, sequence: 1 })).toEqual({
		state: 'expired'
	});
});

it('rolls up weeks from daily rows and includes a leading partial week only with full archive coverage', async () => {
	const { market, db, fetch } = ctx;
	const monday = Date.UTC(2024, 0, 1) / 1000;
	const day = 86400;
	const candles = [1, 7, 8].map((i) => [monday + i * day, '1', '5', '1', '2', '1', '11', 2]);
	fetch.mockImplementation(() =>
		Promise.resolve(
			Response.json({ error: [], result: { XXBTZUSD: candles, last: monday + 8 * day } })
		)
	);
	await expect(market.loadCandles(selection)).resolves.toMatchObject({
		candles: [{ openTime: monday + 7 * day, volume: 22 }]
	});
	db.prepare('INSERT INTO archive_coverage VALUES (?,?,?,?)').run(
		instrument,
		'source',
		monday,
		monday + 7 * day
	);
	await expect(market.loadCandles(selection)).resolves.toMatchObject({
		candles: [{ openTime: monday, volume: 11 }]
	});
});

function bars(close: number) {
	return Response.json({
		bars: { AAPL: [{ t: '2024-01-01T05:00:00Z', o: 20, h: 40, l: 10, c: close, v: 123 }] }
	});
}
const stock = { instrument: 'NASDAQ:AAPL', timeframe: '1D' as const };
it('keeps cached stock data on failed split refresh, then replaces it after successful full history', async () => {
	const { market, fetch } = ctx;
	fetch
		.mockResolvedValueOnce(bars(40))
		.mockResolvedValueOnce(bars(20))
		.mockRejectedValueOnce(Error('failed'))
		.mockResolvedValueOnce(bars(20))
		.mockResolvedValueOnce(bars(20));
	await market.loadCandles(stock);
	await expect(market.loadCandles(stock)).resolves.toMatchObject({
		stale: true,
		candles: [{ close: 40 }]
	});
	await expect(market.loadCandles(stock)).resolves.toMatchObject({
		stale: false,
		candles: [{ close: 20 }]
	});
	expect(fetch).toHaveBeenCalledTimes(5);
});

it('rejects obsolete Alpaca reads after a settings reset even when transport ignores abort', async () => {
	const { market, db, fetch } = ctx;
	const pending = Promise.withResolvers<Response>();
	fetch.mockReturnValueOnce(pending.promise);
	const result = market.loadCandles(stock);
	market.reconfigure();
	pending.resolve(bars(20));
	await expect(result).rejects.toMatchObject({ code: 'provider_failure' });
	expect(db.prepare('SELECT * FROM candles').all()).toEqual([]);
});

it.each([instrument, 'OKX:BTC/USD'])(
	'keeps %s live while applying Alpaca credentials',
	async (instrument) => {
		const { market, socket } = ctx;
		await market.subscribeLive({ ...selection, instrument });

		market.reconfigure();
		expect(socket.close).not.toHaveBeenCalled();
		expect(await market.ackLive({ subscription, sequence: 1 })).toEqual({
			state: 'active'
		});
	}
);

it('finishes Kraken catalog refresh during an OKX Region change', async () => {
	const { market, fetch } = ctx;
	const pending = Promise.withResolvers<Response>();
	fetch.mockReturnValueOnce(pending.promise);
	const catalog = market.listInstruments({ provider: 'kraken' });
	market.changeOkxRegion();
	pending.resolve(
		Response.json({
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
				}
			}
		})
	);
	await expect(catalog).resolves.toMatchObject({ stale: false, instruments: [{ id: instrument }] });
});

it('supports concurrent live subscriptions across Instruments and isolates unsubscribe and provider resets', async () => {
	const { market, send } = ctx;
	const krakenSub = { id: 'sub-kraken', generation: 1 };
	const okxSub = { id: 'sub-okx', generation: 2 };

	await market.subscribeLive({
		instrument: 'KRAKEN:BTC/USD',
		timeframe: '1D',
		subscription: krakenSub
	});
	await market.subscribeLive({
		instrument: 'OKX:BTC/USDT',
		timeframe: '1D',
		subscription: okxSub
	});

	// Both subscriptions remain active and acknowledge independently
	expect(await market.ackLive({ subscription: krakenSub, sequence: 1 })).toEqual({
		state: 'active'
	});
	expect(await market.ackLive({ subscription: okxSub, sequence: 1 })).toEqual({
		state: 'active'
	});
	expect(send.mock.calls.some(([frame]) => frame.subscription.id === krakenSub.id)).toBe(true);
	expect(send.mock.calls.some(([frame]) => frame.subscription.id === okxSub.id)).toBe(true);

	// Changing OKX Region stops only the OKX subscription while keeping Kraken active
	market.changeOkxRegion();
	expect(await market.ackLive({ subscription: okxSub, sequence: 1 })).toEqual({
		state: 'expired'
	});
	expect(await market.ackLive({ subscription: krakenSub, sequence: 1 })).toEqual({
		state: 'active'
	});

	// Re-subscribing a second concurrent stream and unsubscribing only one keeps the other active
	const krakenSub2 = { id: 'sub-kraken-2', generation: 3 };
	await market.subscribeLive({
		instrument: 'KRAKEN:ETH/USD',
		timeframe: '1D',
		subscription: krakenSub2
	});
	await market.unsubscribeLive({ subscription: krakenSub });
	expect(await market.ackLive({ subscription: krakenSub, sequence: 1 })).toEqual({
		state: 'expired'
	});
	expect(await market.ackLive({ subscription: krakenSub2, sequence: 1 })).toEqual({
		state: 'active'
	});
});

it('enforces the 10-subscription budget without disrupting active deliveries and frees slots on unsubscribe or expiry', async () => {
	const { market } = ctx;
	const tokens = Array.from({ length: 10 }, (_, idx) => ({
		id: `sub-${idx + 1}`,
		generation: idx + 1
	}));

	for (let i = 0; i < tokens.length; i += 1) {
		await expect(
			market.subscribeLive({
				instrument: `KRAKEN:ASSET${i}/USD`,
				timeframe: '1D',
				subscription: tokens[i]
			})
		).resolves.toEqual({ subscription: tokens[i] });
	}

	// 11th concurrent subscription is rejected without disrupting active deliveries
	const eleventh = { id: 'sub-11', generation: 11 };
	await expect(
		market.subscribeLive({
			instrument: 'KRAKEN:ASSET10/USD',
			timeframe: '1D',
			subscription: eleventh
		})
	).rejects.toMatchObject({ code: 'invalid_input' });

	for (const token of tokens) {
		expect(await market.ackLive({ subscription: token, sequence: 1 })).toEqual({
			state: 'active'
		});
	}

	// Replacing an existing subscription id does not double-count against the budget
	const replacedFirst = { id: 'sub-1', generation: 12 };
	await expect(
		market.subscribeLive({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			subscription: replacedFirst
		})
	).resolves.toEqual({ subscription: replacedFirst });

	// Unsubscribing one active subscription frees a slot
	await market.unsubscribeLive({ subscription: tokens[1] });
	const twelfth = { id: 'sub-12', generation: 13 };
	await expect(
		market.subscribeLive({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1D',
			subscription: twelfth
		})
	).resolves.toEqual({ subscription: twelfth });

	// Expiring abandoned subscriptions after 60s frees their slots for new subscriptions
	vi.advanceTimersByTime(60_000);
	const afterExpiry = { id: 'sub-13', generation: 14 };
	await expect(
		market.subscribeLive({
			instrument: 'KRAKEN:SOL/USD',
			timeframe: '1D',
			subscription: afterExpiry
		})
	).resolves.toEqual({ subscription: afterExpiry });
});
