import { parseInstrumentId, type Instrument } from '#lib/types/market.ts';
import type { MarketDataProvider } from './types.ts';

async function getData(request: typeof fetch, path: string): Promise<unknown[]> {
	const response = await request('https://openapi.okx.com/api/v5/' + path, {
		signal: AbortSignal.timeout(10000)
	});
	if (!response.ok) throw Error('OKX HTTP ' + response.status);
	const payload: unknown = await response.json();
	if (
		!payload ||
		typeof payload !== 'object' ||
		!('code' in payload) ||
		payload.code !== '0' ||
		!('data' in payload) ||
		!Array.isArray(payload.data)
	)
		throw Error('Invalid OKX response');
	return payload.data;
}

function decimals(step: string) {
	if (!/^\d+(\.\d+)?$/.test(step) || Number(step) <= 0) throw Error('Invalid OKX increment');
	return step.split('.')[1]?.replace(/0+$/, '').length ?? 0;
}

function catalog(rows: unknown[], now: number) {
	const instruments: Instrument[] = [];
	for (const raw of rows) {
		const row = raw as Record<string, string>;
		if (
			row.instType !== 'SPOT' ||
			row.state !== 'live' ||
			Number(row.listTime) > now ||
			Number(row.contTdSwTime) > now
		)
			continue;
		const { baseCcy, quoteCcy, instId, tickSz, lotSz } = row;
		if (!baseCcy || !quoteCcy || !instId) throw Error('Invalid OKX pair');
		const base = baseCcy.toUpperCase(),
			quote = quoteCcy.toUpperCase();
		const symbol = base + '/' + quote;
		instruments.push({
			id: 'OKX:' + symbol,
			provider: 'okx',
			exchange: 'OKX',
			assetClass: 'crypto',
			base,
			quote,
			symbol,
			displayName: symbol,
			wireSymbol: instId,
			tickSize: tickSz,
			priceDecimals: decimals(tickSz),
			volumeDecimals: decimals(lotSz)
		});
	}
	return instruments;
}

export function createOkxProvider(request = fetch, now = Date.now): MarketDataProvider {
	return {
		provider: 'okx',
		exchanges: ['OKX'],
		synthesizesMonthlyFromDaily: false,
		ownsInstrument(id) {
			const parsed = parseInstrumentId(id);
			return parsed?.exchange === 'OKX' && parsed.symbol.includes('/');
		},
		async fetchCatalog() {
			return catalog(await getData(request, 'public/instruments?instType=SPOT'), now());
		},
		async fetchCandles() {
			throw Error('OKX candles unavailable');
		},
		liveHub: {
			subscribe(_instrument, _timeframe, subscriber) {
				subscriber.onStatusChange('stale');
				return () => {};
			}
		}
	};
}
