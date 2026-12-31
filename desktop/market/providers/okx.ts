import { setTimeout as delay } from 'node:timers/promises';
import {
	getUtcWeekStartSeconds,
	getUtcMonthStartSeconds,
	TIMEFRAME_SECONDS,
	type Candle,
	type Timeframe,
	parseInstrumentId,
	type Instrument
} from '#lib/types/market.ts';
import type { MarketDataProvider } from './types.ts';

class TemporaryFailure extends Error {
	constructor(readonly retryAfter = 0) {
		super('Temporary OKX failure');
	}
}

async function getData(
	request: typeof fetch,
	path: string,
	signal?: AbortSignal
): Promise<unknown[]> {
	const response = await request('https://openapi.okx.com/api/v5/' + path, {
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

export const OKX_BARS: Record<Timeframe, string> = {
	'1H': '1H',
	'4H': '4H',
	'1D': '1Dutc',
	'1W': '1Wutc',
	'1M': '1Mutc'
};

export function parseOkxCandle(row: unknown): Candle {
	if (
		!Array.isArray(row) ||
		row.length !== 9 ||
		!row.every(
			(value) =>
				typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value))
		) ||
		(row[8] !== '1' && row[8] !== '0')
	)
		throw Error('Invalid OKX candle');
	const [ms, open, high, low, close, volume] = row.map(Number);
	if (
		!Number.isSafeInteger(ms) ||
		ms % 1000 !== 0 ||
		low > Math.min(open, close) ||
		high < Math.max(open, close)
	)
		throw Error('Invalid OKX candle');
	return {
		openTime: ms / 1000,
		open,
		high,
		low,
		close,
		volume,
		isClosed: row[8] === '1'
	};
}

function bucket(time: number, timeframe: Timeframe) {
	if (timeframe === '1W') return getUtcWeekStartSeconds(time);
	if (timeframe === '1M') return getUtcMonthStartSeconds(time);
	return Math.floor(time / TIMEFRAME_SECONDS[timeframe]) * TIMEFRAME_SECONDS[timeframe];
}

async function recent(
	request: typeof fetch,
	instId: string,
	timeframe: Timeframe,
	now: number
): Promise<Candle[]> {
	const params = new URLSearchParams({
		instId,
		bar: OKX_BARS[timeframe],
		limit: '300'
	});
	const rows = await getData(request, 'market/candles?' + params.toString());
	const snapshots = new Map<number, Candle>();
	for (const row of rows) {
		const candle = parseOkxCandle(row);
		if (!snapshots.get(candle.openTime)?.isClosed) snapshots.set(candle.openTime, candle);
	}
	const candles = [...snapshots.values()].sort((a, b) => a.openTime - b.openTime);
	if (!candles.length) throw Error('Missing OKX candles');
	if (candles.every((c) => bucket(c.openTime, timeframe) === c.openTime)) return candles;
	if (timeframe === '1H') throw Error('Misaligned OKX hourly candles');
	const source = timeframe === '1W' || timeframe === '1M' ? '1D' : '1H';
	const parts = await recent(request, instId, source, now);
	return aggregate(parts, TIMEFRAME_SECONDS[source], timeframe, now);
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
	if (!result.length) throw Error('Incomplete OKX history');
	return result;
}

export function createOkxProvider(request = fetch, now = Date.now): MarketDataProvider {
	let nextHistoryRequest = 0;
	async function history(path: string, signal: AbortSignal) {
		for (let attempt = 0; ; attempt++) {
			while (nextHistoryRequest > Date.now())
				await delay(nextHistoryRequest - Date.now(), undefined, { signal });
			signal.throwIfAborted();
			nextHistoryRequest = Date.now() + 110;
			try {
				return await getData(request, path, signal);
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

	return {
		provider: 'okx',
		exchanges: ['OKX'],
		synthesizesMonthlyFromDaily: false,
		ownsInstrument(id) {
			const parsed = parseInstrumentId(id);
			return parsed?.exchange === 'OKX' && parsed.symbol.includes('/');
		},
		async fetchOlder(instId, timeframe, before, signal) {
			const params = new URLSearchParams({
				instId,
				bar: OKX_BARS[timeframe],
				limit: '300',
				after: String(before * 1000)
			});
			const rows = await history('market/history-candles?' + params.toString(), signal);
			const older = new Map<number, Candle>();
			for (const row of rows) {
				const candle = parseOkxCandle(row);
				if (candle.openTime >= before) continue;
				if (!candle.isClosed || bucket(candle.openTime, timeframe) !== candle.openTime)
					throw Error('Invalid older OKX candle');
				older.set(candle.openTime, candle);
			}
			if (rows.length && !older.size) throw Error('OKX history did not advance');
			return [...older.values()].sort((a, b) => a.openTime - b.openTime);
		},
		async fetchCatalog() {
			return catalog(await getData(request, 'public/instruments?instType=SPOT'), now());
		},
		async fetchCandles({ symbol, timeframe, wireSymbol }) {
			return {
				candles: await recent(
					request,
					wireSymbol ?? symbol.replace('/', '-'),
					timeframe,
					now() / 1000
				)
			};
		},
		liveHub: {
			subscribe(_instrument, _timeframe, subscriber) {
				subscriber.onStatusChange('stale');
				return () => {};
			}
		}
	};
}
