import {
	KRAKEN_INTERVAL_MINUTES,
	type Candle,
	type NativeKrakenTimeframe
} from '#lib/types/market.ts';

const KRAKEN_OHLC_ENDPOINT = 'https://api.kraken.com/0/public/OHLC';

export type FetchFn = typeof fetch;

export class KrakenApiError extends Error {
	readonly status?: number;
	readonly krakenErrors?: string[];

	constructor(message: string, options?: { status?: number; krakenErrors?: string[] }) {
		super(message);
		this.name = 'KrakenApiError';
		this.status = options?.status;
		this.krakenErrors = options?.krakenErrors;
	}
}

type KrakenOhlcTuple = [number, string, string, string, string, string, string, number];

interface KrakenOhlcPayload {
	error?: string[];
	result?: Record<string, KrakenOhlcTuple[] | number>;
}

export interface FetchKrakenOhlcOptions {
	pair: string;
	timeframe: NativeKrakenTimeframe;
	since?: number;
	fetch?: FetchFn;
}

export interface FetchKrakenOhlcResult {
	candles: Candle[];
	last: number;
}

export async function fetchKrakenOhlc(
	options: FetchKrakenOhlcOptions
): Promise<FetchKrakenOhlcResult> {
	const fetchImpl = options.fetch ?? globalThis.fetch;
	const url = new URL(KRAKEN_OHLC_ENDPOINT);
	url.searchParams.set('pair', options.pair);
	url.searchParams.set('interval', String(KRAKEN_INTERVAL_MINUTES[options.timeframe]));
	if (options.since !== undefined) {
		url.searchParams.set('since', String(options.since));
	}

	const response = await fetchImpl(url.toString(), {
		headers: { accept: 'application/json' }
	});

	if (!response.ok) {
		throw new KrakenApiError(`Kraken OHLC request failed with HTTP ${response.status}`, {
			status: response.status
		});
	}

	const payload = (await response.json()) as KrakenOhlcPayload;

	if (Array.isArray(payload.error) && payload.error.length > 0) {
		throw new KrakenApiError(`Kraken OHLC API error: ${payload.error.join(', ')}`, {
			krakenErrors: payload.error
		});
	}

	if (!payload.result || typeof payload.result !== 'object') {
		throw new KrakenApiError('Kraken OHLC response missing result payload');
	}

	const last = typeof payload.result.last === 'number' ? payload.result.last : 0;
	const seriesKey = Object.keys(payload.result).find((key) => key !== 'last');
	const rawRows = seriesKey ? payload.result[seriesKey] : undefined;

	if (!Array.isArray(rawRows)) {
		throw new KrakenApiError('Kraken OHLC response missing candle series');
	}

	const candles: Candle[] = rawRows.map((row) => {
		const openTime = Number(row[0]);
		return {
			openTime,
			open: Number(row[1]),
			high: Number(row[2]),
			low: Number(row[3]),
			close: Number(row[4]),
			volume: Number(row[6]),
			isClosed: openTime <= last
		};
	});

	return { candles, last };
}
