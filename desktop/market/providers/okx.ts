import { advancesSnapshot } from '#lib/live/snapshot.ts';
import { setTimeout as delay } from 'node:timers/promises';
import {
	OKX_BARS,
	parseOkxCandle,
	bucket,
	constituent,
	stepSeconds,
	type OkxInterval
} from './okxCandles.ts';
export { OKX_BARS, parseOkxCandle } from './okxCandles.ts';
import { createOkxLiveHub, type OkxLiveOptions } from './okxLive.ts';
import {
	type Candle,
	type Timeframe,
	providerOwnsInstrument,
	type Instrument
} from '#lib/types/market.ts';
import { OKX_SERVICES } from '../okx/region.ts';
import type { OkxRegion } from '#lib/types/market.ts';
import type { MarketDataProvider } from './types.ts';

class TemporaryFailure extends Error {
	constructor(readonly retryAfter = 0) {
		super('Temporary OKX failure');
	}
}

async function getData(
	request: typeof fetch,
	region: OkxRegion,
	path: string,
	signal?: AbortSignal
): Promise<unknown[]> {
	const response = await request(OKX_SERVICES[region].rest + '/api/v5/' + path, {
		signal: signal
			? AbortSignal.any([signal, AbortSignal.timeout(10000)])
			: AbortSignal.timeout(10000)
	});
	const payload: unknown = await response.json().catch(() => null);
	const code = payload && typeof payload === 'object' && 'code' in payload ? payload.code : null;
	if (
		response.status === 429 ||
		response.status === 408 ||
		response.status >= 500 ||
		['50004', '50011', '50013', '50026', '50040'].some((value) => value === code)
	) {
		const retry = response.headers.get('retry-after') ?? '0';
		throw new TemporaryFailure(
			Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - Date.now() || 0
		);
	}
	if (!response.ok) throw Error('OKX HTTP ' + response.status);
	if (
		!payload ||
		typeof payload !== 'object' ||
		!('code' in payload) ||
		payload.code !== '0' ||
		!('data' in payload) ||
		!Array.isArray(payload.data)
	)
		throw Error('Invalid OKX response');
	return payload.data as unknown[];
}

function decimals(step: string) {
	if (!/^\d+(\.\d+)?$/.test(step) || Number(step) <= 0) throw Error('Invalid OKX increment');
	return step.split('.')[1]?.replace(/0+$/, '').length ?? 0;
}

function catalog(rows: unknown[], now: number) {
	const instruments: Instrument[] = [];
	for (const raw of rows) {
		const row = raw as Record<string, string>;
		if (!row || typeof row.instType !== 'string' || typeof row.state !== 'string' || !row.state)
			throw Error('Invalid OKX listing');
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

async function recent(
	request: typeof fetch,
	region: OkxRegion,
	instId: string,
	timeframe: OkxInterval,
	now: number,
	signal?: AbortSignal
): Promise<Candle[]> {
	const params = new URLSearchParams({ instId, bar: OKX_BARS[timeframe], limit: '300' });
	const rows = await getData(request, region, 'market/candles?' + params.toString(), signal);
	signal?.throwIfAborted();
	const snapshots = new Map<number, Candle>();
	for (const row of rows) {
		const candle = parseOkxCandle(row);
		const prior = snapshots.get(candle.openTime);
		if (!prior || advancesSnapshot(candle, prior)) snapshots.set(candle.openTime, candle);
	}
	const candles = [...snapshots.values()].sort((a, b) => a.openTime - b.openTime);
	if (!candles.length) throw Error('Missing OKX candles');
	if (candles.every((c) => bucket(c.openTime, timeframe) === c.openTime)) return candles;
	if (timeframe === '15m') throw Error('Misaligned OKX constituents');
	const source = constituent(timeframe);
	const parts = await recent(request, region, instId, source, now, signal);
	const result = aggregate(parts, stepSeconds(source), timeframe, now);
	if (!result.length) throw Error('Incomplete OKX history');
	return result;
}

function aggregate(parts: Candle[], step: number, timeframe: Timeframe, now: number) {
	const result: Candle[] = [];
	let current: Candle | undefined;
	let expected = 0;
	for (const part of parts) {
		const start = bucket(part.openTime, timeframe);
		if (part.openTime === start) {
			current = { ...part };
			expected = start;
		}
		if (!current || expected !== part.openTime || current.openTime !== start) continue;
		if (expected !== start) {
			current.high = Math.max(current.high, part.high);
			current.low = Math.min(current.low, part.low);
			current.close = part.close;
			current.volume += part.volume;
			current.isClosed &&= part.isClosed;
		}
		expected += step;
		if (bucket(expected, timeframe) !== start && current.isClosed && expected <= now) {
			result.push(current);
			current = undefined;
		}
	}
	if (current && current.openTime === bucket(now, timeframe) && expected > now)
		result.push({ ...current, isClosed: false });

	return result;
}

export function createOkxProvider(
	request = fetch,
	now = Date.now,
	region: OkxRegion = 'global',
	live: OkxLiveOptions = {}
): MarketDataProvider {
	function wireSymbol(instrument: string) {
		return live.wireSymbol?.(instrument) ?? instrument.slice(4).replace('/', '-');
	}
	let nextHistoryRequest = 0;
	async function history(path: string, signal: AbortSignal) {
		for (let attempt = 0; ; attempt++) {
			while (nextHistoryRequest > Date.now())
				await delay(nextHistoryRequest - Date.now(), undefined, { signal });
			signal.throwIfAborted();
			nextHistoryRequest = Date.now() + 110;
			try {
				return await getData(request, region, path, signal);
			} catch (error) {
				signal.throwIfAborted();
				const temporary = error instanceof TemporaryFailure;
				if (
					!temporary &&
					!(error instanceof TypeError) &&
					!(error instanceof Error && error.name === 'TimeoutError')
				)
					throw error;
				nextHistoryRequest =
					Date.now() +
					Math.max(temporary ? error.retryAfter : 0, 500 * 2 ** attempt + Math.random() * 200);
				if (attempt >= 4) throw error;
			}
		}
	}

	async function older(
		instId: string,
		timeframe: OkxInterval,
		before: number,
		signal: AbortSignal
	): Promise<Candle[]> {
		const params = new URLSearchParams({
			instId,
			bar: OKX_BARS[timeframe],
			limit: '300',
			after: String(before * 1000)
		});
		const rows = await history('market/history-candles?' + params.toString(), signal);
		signal.throwIfAborted();
		if (!rows.length) return [];
		const page = new Map<number, Candle>();
		for (const row of rows) {
			const candle = parseOkxCandle(row);
			if (candle.openTime < before) page.set(candle.openTime, candle);
		}
		if (!page.size) throw Error('OKX history did not advance');
		const candles = [...page.values()].sort((a, b) => a.openTime - b.openTime);
		if (candles.every((c) => bucket(c.openTime, timeframe) === c.openTime)) {
			if (candles.some((c) => !c.isClosed)) throw Error('Invalid older OKX candle');
			return candles;
		}
		if (timeframe === '15m') throw Error('Misaligned OKX constituents');
		const source = constituent(timeframe);
		let cursor = before;
		const parts: Candle[] = [];
		for (;;) {
			const chunk = await older(instId, source, cursor, signal);
			if (!chunk.length) return [];
			parts.unshift(...chunk);
			cursor = chunk[0].openTime;
			const complete = aggregate(parts, stepSeconds(source), timeframe, before);
			if (complete.length) return complete;
			if (bucket(cursor, timeframe) !== bucket(before - 1, timeframe))
				throw Error('Incomplete older OKX period');
		}
	}

	return {
		provider: 'okx',
		exchanges: ['OKX'],
		synthesizesMonthlyFromDaily: false,
		ownsInstrument: (id) => providerOwnsInstrument('okx', id),
		fetchOlder(instrument, timeframe, before, signal) {
			return older(wireSymbol(instrument), timeframe, before, signal);
		},
		async fetchCatalog() {
			return catalog(await getData(request, region, 'public/instruments?instType=SPOT'), now());
		},
		async fetchCandles({ instrument, timeframe, signal }) {
			return {
				candles: await recent(
					request,
					region,
					wireSymbol(instrument),
					timeframe,
					now() / 1000,
					signal
				)
			};
		},
		liveHub: createOkxLiveHub({
			...live,
			wireSymbol,
			url: live.url ?? OKX_SERVICES[region].websocket
		})
	};
}
