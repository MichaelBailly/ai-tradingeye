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
	request.mockImplementation(async (input) => {
		const url = new URL(String(input));
		if (url.hostname === 'api.kraken.com') return Response.json({ error: [], result: {} });
		if (url.href !== 'https://openapi.okx.com/api/v5/public/instruments?instType=SPOT')
			throw Error(url.href);
		return Response.json({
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
