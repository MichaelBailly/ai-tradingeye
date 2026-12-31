import { expect, it, vi, afterEach } from 'vitest';
import { openDatabase } from '../database.ts';
import { createMarket } from './index.ts';

const pair = {
	instType: 'SPOT',
	state: 'live',
	instId: 'BTC-TRY',
	baseCcy: 'BTC',
	quoteCcy: 'TRY',
	tickSz: '0.2500',
	lotSz: '0.00000001'
};
const instrument = 'OKX:BTC/TRY';
const request = vi.fn<typeof fetch>();
function respond(body: unknown) {
	return Promise.resolve(Response.json(body));
}
function setup() {
	const db = openDatabase(':memory:');
	const market = createMarket(
		db,
		() => null,
		() => {},
		{ fetch: request }
	);
	return { market, db };
}
let ctx: ReturnType<typeof setup>;
afterEach(() => {
	ctx.market.dispose();
	ctx.db.close();
	request.mockReset();
});

it('discovers active Global spot pairs and retains wire identifiers and tick precision in the catalog', async () => {
	ctx = setup();
	request.mockImplementation((input) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.hostname === 'api.kraken.com') return respond({ error: [], result: {} });
		if (url.href !== 'https://openapi.okx.com/api/v5/public/instruments?instType=SPOT')
			throw Error(url.href);
		return respond({
			code: '0',
			data: [
				pair,
				...[
					{ state: 'suspend' },
					{ state: 'preopen' },
					{ instType: 'SWAP' },
					{ listTime: '4102444800000' },
					{ contTdSwTime: '4102444800000' }
				].map((fields, i) => ({ ...pair, baseCcy: 'ALT' + i, ...fields }))
			]
		});
	});
	for (let i = 0; i < 2; i++) {
		const result = await ctx.market.listInstruments({});
		expect(result.instruments).toMatchObject([
			{
				id: instrument,
				provider: 'okx',
				exchange: 'OKX',
				assetClass: 'crypto',
				wireSymbol: 'BTC-TRY',
				priceDecimals: 2,
				volumeDecimals: 8,
				tickSize: '0.2500'
			}
		]);
	}
});

function row(date: string, confirm = '1') {
	return [String(Date.parse(date)), '10', '12', '9', '11.123', '7.25', '78', '78', confirm];
}

it.each([
	['1H', '1H', '2024-02-29T23:00Z'],
	['4H', '4H', '2024-02-29T20:00Z'],
	['1D', '1Dutc', '2024-02-29'],
	['1W', '1Wutc', '2024-02-26'],
	['1M', '1Mutc', '2024-02-01']
] as const)(
	'loads native OKX %s with saved precision, raw prices and base volume',
	async (timeframe, bar, start) => {
		ctx = setup();
		request.mockImplementation((input) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (url.hostname === 'api.kraken.com') return respond({ error: [], result: {} });
			if (url.pathname === '/api/v5/public/instruments')
				return respond({ code: '0', data: [{ ...pair, instId: 'Btc-TRY' }] });
			if (
				url.hostname !== 'openapi.okx.com' ||
				url.pathname !== '/api/v5/market/candles' ||
				url.searchParams.get('bar') !== bar ||
				url.searchParams.get('instId') !== 'Btc-TRY'
			)
				throw Error(url.href);
			return respond({
				code: '0',
				data: [row(timeframe === '1W' ? '2024-03-04' : '2024-03-01', '0'), row(start)]
			});
		});
		await ctx.market.listInstruments({});
		ctx.market.reset();
		await expect(ctx.market.loadCandles({ instrument, timeframe })).resolves.toMatchObject({
			instrument,
			timeframe,
			priceDecimals: 2,
			volumeDecimals: 8,
			stale: false,
			candles: [
				{
					openTime: Date.parse(start) / 1000,
					open: 10,
					high: 12,
					low: 9,
					close: 11.123,
					volume: 7.25,
					isClosed: true
				},
				{ isClosed: false }
			]
		});
	}
);

it.each([
	['1W', '2024-02-26', 7],
	['1M', '2024-02-01', 29]
] as const)(
	'rebuilds misaligned %s using complete UTC days and omits partial past periods',
	async (timeframe, start, days) => {
		ctx = setup();
		const first = Date.parse(start);
		const daily = Array.from({ length: days + 2 }, (_, i) =>
			row(new Date(first + (i - 1) * 86400000).toISOString())
		);
		request.mockImplementation((input) =>
			respond({
				code: '0',
				data:
					new URL(input instanceof Request ? input.url : input).searchParams.get('bar') === '1Dutc'
						? [...daily, daily[1]].reverse()
						: [row('2024-02-25T16:00Z')]
			})
		);
		await expect(ctx.market.loadCandles({ instrument, timeframe })).resolves.toMatchObject({
			candles: [
				{ openTime: first / 1000, isClosed: true, volume: timeframe === '1W' ? 50.75 : 210.25 }
			]
		});
	}
);

it('bridges a disconnect longer than the recent OKX response back to retained history', async () => {
	ctx = setup();
	const selection = { instrument, timeframe: '1D' as const };
	request.mockResolvedValueOnce(Response.json({ code: '0', data: [row('2024-01-01')] }));
	await ctx.market.loadCandles(selection);
	request.mockImplementation((input) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.pathname === '/api/v5/market/candles')
			return respond({ code: '0', data: [row('2024-01-05', '0'), row('2024-01-04')] });
		if (
			url.pathname === '/api/v5/market/history-candles' &&
			url.searchParams.get('after') === String(Date.parse('2024-01-04'))
		)
			return respond({
				code: '0',
				data: [row('2024-01-03'), row('2024-01-02'), row('2024-01-01')]
			});
		throw Error(url.href);
	});
	const recovered = await ctx.market.loadCandles(selection);
	expect(recovered.candles.map((c) => c.openTime)).toEqual([
		1704067200, 1704153600, 1704240000, 1704326400, 1704412800
	]);
});

it('refreshes OKX independently and keeps the last valid catalog through malformed replies', async () => {
	ctx = setup();
	request.mockImplementation((input) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.hostname === 'api.kraken.com') throw Error('Kraken offline');
		return respond({ code: '0', data: [pair] });
	});
	const first = await ctx.market.listInstruments({ provider: 'okx' });
	expect(first.stale).toBe(false);
	request.mockImplementation(() => respond({ code: '0', data: [{}] }));
	expect(await ctx.market.listInstruments({ provider: 'okx' })).toMatchObject({
		stale: true,
		instruments: [{ id: instrument }]
	});
	request.mockImplementation(() => respond({ code: '0', data: [{ ...pair, state: 'suspend' }] }));
	expect(await ctx.market.listInstruments({ provider: 'okx' })).toMatchObject({
		stale: false,
		instruments: []
	});
});

it('never replaces a newer catalog with a late response from a superseded request', async () => {
	ctx = setup();
	const late = Promise.withResolvers<Response>();
	request
		.mockReturnValueOnce(late.promise)
		.mockImplementationOnce(() => respond({ code: '0', data: [pair] }));
	const older = ctx.market.listInstruments({ provider: 'okx' }).catch(() => null);
	await ctx.market.listInstruments({ provider: 'okx' });
	late.resolve(Response.json({ code: '0', data: [] }));
	await older;
	request.mockRejectedValueOnce(Error('offline'));
	expect((await ctx.market.listInstruments({ provider: 'okx' })).instruments).toMatchObject([
		{ id: instrument }
	]);
});

it('reconstructs older UTC weeks across short daily pages after a misaligned weekly page', async () => {
	ctx = setup();
	const selection = { instrument, timeframe: '1W' as const };
	request.mockImplementation((input) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.pathname.endsWith('/candles')) return respond({ code: '0', data: [row('2024-01-08')] });
		if (url.searchParams.get('bar') === '1Wutc')
			return respond({ code: '0', data: [row('2023-12-31T16:00Z')] });
		const cursor = Number(url.searchParams.get('after'));
		const data =
			cursor === Date.parse('2024-01-08')
				? [7, 6, 5]
				: cursor === Date.parse('2024-01-05')
					? [4, 3, 2, 1]
					: [];
		return respond({ code: '0', data: data.map((day) => row('2024-01-0' + day)) });
	});
	await ctx.market.loadCandles(selection);
	const page = await ctx.market.older(
		{ ...selection, jobId: 'older' },
		new AbortController().signal
	);
	expect(page.candles).toMatchObject([{ openTime: 1704067200, isClosed: true, volume: 50.75 }]);
});
