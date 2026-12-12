import type { FetchFn } from '#lib/server/providers/transport.ts';
import {
	KRAKEN_INTERVAL_MINUTES,
	type Candle,
	type NativeKrakenTimeframe
} from '#lib/types/market.ts';

export type { FetchFn };

export const DEFAULT_KRAKEN_API_BASE_URL = 'https://api.kraken.com';

/**
 * Resolves the Kraken REST API base URL, honoring the optional `KRAKEN_API_BASE_URL`
 * internal/test override declared in `src/env.ts`.
 */
export function getKrakenApiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
	return env.KRAKEN_API_BASE_URL?.trim().replace(/\/+$/, '') || DEFAULT_KRAKEN_API_BASE_URL;
}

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

interface KrakenEnvelope<T> {
	error?: string[];
	result?: T;
}

export async function fetchKrakenJson<T>(
	url: string,
	endpointLabel: string,
	fetchImpl: FetchFn = globalThis.fetch
): Promise<T> {
	const response = await fetchImpl(url, {
		headers: { accept: 'application/json' }
	});

	if (!response.ok) {
		throw new KrakenApiError(
			`Kraken ${endpointLabel} request failed with HTTP ${response.status}`,
			{
				status: response.status
			}
		);
	}

	const payload = (await response.json()) as KrakenEnvelope<T>;

	if (Array.isArray(payload.error) && payload.error.length > 0) {
		throw new KrakenApiError(`Kraken ${endpointLabel} API error: ${payload.error.join(', ')}`, {
			krakenErrors: payload.error
		});
	}

	if (!payload.result || typeof payload.result !== 'object') {
		throw new KrakenApiError(`Kraken ${endpointLabel} response missing result payload`);
	}

	return payload.result;
}

type KrakenOhlcTuple = [number, string, string, string, string, string, string, number];

type KrakenOhlcResult = Record<string, KrakenOhlcTuple[] | number>;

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
	const url = new URL(`${getKrakenApiBaseUrl()}/0/public/OHLC`);
	url.searchParams.set('pair', options.pair);
	url.searchParams.set('interval', String(KRAKEN_INTERVAL_MINUTES[options.timeframe]));
	if (options.since !== undefined) {
		url.searchParams.set('since', String(options.since));
	}

	const result = await fetchKrakenJson<KrakenOhlcResult>(url.toString(), 'OHLC', options.fetch);

	const last = typeof result.last === 'number' ? result.last : 0;
	const seriesKey = Object.keys(result).find((key) => key !== 'last');
	const rawRows = seriesKey ? result[seriesKey] : undefined;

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
