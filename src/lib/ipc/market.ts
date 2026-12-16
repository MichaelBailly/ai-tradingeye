import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { MarketDataTransport, MarketSelection } from '#lib/market/session.ts';
import type { CandlesResponse, InstrumentsResponse } from '#lib/types/market.ts';
import { DesktopIpcError, normalizeIpcError } from './startup.ts';
import type { TauriInvoke } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isCandlesResponse(value: unknown): value is CandlesResponse {
	if (!isRecord(value)) return false;
	return (
		typeof value.instrument === 'string' &&
		typeof value.timeframe === 'string' &&
		Array.isArray(value.candles) &&
		typeof value.stale === 'boolean' &&
		(value.error === undefined || typeof value.error === 'string')
	);
}

function isInstrumentsResponse(value: unknown): value is InstrumentsResponse {
	if (!isRecord(value)) return false;
	return (
		Array.isArray(value.instruments) &&
		typeof value.stale === 'boolean' &&
		(value.syncedAt === null ||
			(typeof value.syncedAt === 'number' && Number.isFinite(value.syncedAt))) &&
		(value.error === undefined || typeof value.error === 'string')
	);
}

export async function listInstrumentsIpc(
	query?: string,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<InstrumentsResponse> {
	const args: Record<string, unknown> = {};
	if (query !== undefined && query.trim().length > 0) {
		args.query = query.trim();
	}

	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('list_instruments', args);
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isInstrumentsResponse(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid instruments response payload received from desktop backend.'
		);
	}

	return raw;
}

export async function loadCandlesIpc(
	selection: Pick<MarketSelection, 'instrument' | 'timeframe'>,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<CandlesResponse> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('load_candles', {
			instrument: selection.instrument,
			timeframe: selection.timeframe
		});
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isCandlesResponse(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid candles response payload received from desktop backend.'
		);
	}

	return raw;
}

/** Typed Tauri IPC transport for Market Data Session. */
export function createIpcMarketData(invokeFn: TauriInvoke = tauriInvoke): MarketDataTransport {
	return {
		loadCandles(selection) {
			return loadCandlesIpc(selection, invokeFn);
		},
		listInstruments(_signal, query) {
			return listInstrumentsIpc(query, invokeFn);
		}
	};
}
