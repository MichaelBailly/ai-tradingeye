import type { FetchFn } from '#lib/server/providers/transport.ts';
import type { ConnectionStatus } from '#lib/types/market.ts';
import { AlpacaApiError, fetchAlpacaJson } from './client';
import type { AlpacaConfig, AlpacaDataFeed } from './config';

export const DEFAULT_CLOCK_SAFETY_TTL_MS = 60_000;

interface RawAlpacaClockResponse {
	timestamp?: unknown;
	is_open?: unknown;
	next_open?: unknown;
	next_close?: unknown;
}

export interface AlpacaClockSnapshot {
	isOpen: boolean;
	timestampMs: number;
	nextOpenMs: number;
	nextCloseMs: number;
}

export type AlpacaMarketSessionStatus = Extract<
	ConnectionStatus,
	'live' | 'delayed' | 'market_closed'
>;

export interface AlpacaMarketClockOptions {
	config: Pick<AlpacaConfig, 'apiKeyId' | 'apiSecretKey' | 'tradingBaseUrl' | 'dataFeed'>;
	fetch?: FetchFn;
	now?: () => number;
	safetyTtlMs?: number;
}

export interface AlpacaMarketClock {
	getClock(): Promise<AlpacaClockSnapshot>;
	getMarketStatus(): Promise<AlpacaMarketSessionStatus>;
	clearCache(): void;
}

export function resolveAlpacaMarketStatus(
	isOpen: boolean,
	dataFeed: AlpacaDataFeed
): AlpacaMarketSessionStatus {
	if (!isOpen) return 'market_closed';
	return dataFeed === 'delayed_sip' ? 'delayed' : 'live';
}

function parseTimestampMs(raw: unknown, field: string): number {
	if (typeof raw !== 'string') {
		throw new AlpacaApiError(`Malformed Alpaca /v2/clock response: missing ${field}`);
	}
	const parsed = Date.parse(raw);
	if (!Number.isFinite(parsed)) {
		throw new AlpacaApiError(`Malformed Alpaca /v2/clock response: invalid ${field}`);
	}
	return parsed;
}

function parseClockResponse(raw: RawAlpacaClockResponse): AlpacaClockSnapshot {
	if (typeof raw !== 'object' || raw === null || typeof raw.is_open !== 'boolean') {
		throw new AlpacaApiError('Malformed Alpaca /v2/clock response: missing is_open');
	}
	return {
		isOpen: raw.is_open,
		timestampMs: parseTimestampMs(raw.timestamp, 'timestamp'),
		nextOpenMs: parseTimestampMs(raw.next_open, 'next_open'),
		nextCloseMs: parseTimestampMs(raw.next_close, 'next_close')
	};
}

export function createAlpacaMarketClock(options: AlpacaMarketClockOptions): AlpacaMarketClock {
	const now = options.now ?? (() => Date.now());
	const safetyTtlMs = options.safetyTtlMs ?? DEFAULT_CLOCK_SAFETY_TTL_MS;
	const url = `${options.config.tradingBaseUrl}/v2/clock`;

	let cached: { snapshot: AlpacaClockSnapshot; expiresAtMs: number } | null = null;
	let inFlight: Promise<AlpacaClockSnapshot> | null = null;

	async function fetchAndCache(): Promise<AlpacaClockSnapshot> {
		const raw = await fetchAlpacaJson<RawAlpacaClockResponse>(
			url,
			options.config,
			'/v2/clock',
			options.fetch
		);
		const snapshot = parseClockResponse(raw);
		const fetchedAtMs = now();
		const nextTransitionMs = snapshot.isOpen ? snapshot.nextCloseMs : snapshot.nextOpenMs;
		const expiresAtMs =
			nextTransitionMs > fetchedAtMs ? nextTransitionMs : fetchedAtMs + safetyTtlMs;
		cached = { snapshot, expiresAtMs };
		return snapshot;
	}

	async function getClock(): Promise<AlpacaClockSnapshot> {
		if (cached && now() < cached.expiresAtMs) {
			return cached.snapshot;
		}
		if (!inFlight) {
			inFlight = fetchAndCache().finally(() => {
				inFlight = null;
			});
		}
		return inFlight;
	}

	return {
		getClock,
		async getMarketStatus(): Promise<AlpacaMarketSessionStatus> {
			const snapshot = await getClock();
			return resolveAlpacaMarketStatus(snapshot.isOpen, options.config.dataFeed);
		},
		clearCache() {
			cached = null;
		}
	};
}
