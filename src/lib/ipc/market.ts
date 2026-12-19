import { invoke as electronInvoke } from './bridge.ts';
import type { MarketDataTransport, MarketSelection } from '#lib/market/session.ts';
import type { CandlesResponse, InstrumentsResponse } from '#lib/types/market.ts';
import { DesktopIpcError, invokeDesktopCommand, isRecord } from './invoke.ts';
import type { DesktopInvoke } from './types.ts';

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
	invokeFn: DesktopInvoke = electronInvoke
): Promise<InstrumentsResponse> {
	const args: Record<string, unknown> = {};
	if (query !== undefined && query.trim().length > 0) {
		args.query = query.trim();
	}

	const raw = await invokeDesktopCommand<unknown>('list_instruments', args, invokeFn);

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
	invokeFn: DesktopInvoke = electronInvoke
): Promise<CandlesResponse> {
	const raw = await invokeDesktopCommand<unknown>(
		'load_candles',
		{
			instrument: selection.instrument,
			timeframe: selection.timeframe
		},
		invokeFn
	);

	if (!isCandlesResponse(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid candles response payload received from desktop backend.'
		);
	}

	return raw;
}

/** Typed Desktop IPC transport for Market Data Session. */
export function createIpcMarketData(invokeFn: DesktopInvoke = electronInvoke): MarketDataTransport {
	return {
		async backfillHistory(selection, signal) {
			const jobId = crypto.randomUUID();
			const cancel = () => {
				void invokeDesktopCommand('cancel_history', { jobId }, invokeFn).catch(() => {});
			};
			if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
			signal.addEventListener('abort', cancel, { once: true });
			try {
				const raw = await invokeDesktopCommand<unknown>(
					'backfill_history',
					{ ...selection, jobId },
					invokeFn
				);
				if (!isCandlesResponse(raw)) throw new Error('Invalid archive history response');
				return raw;
			} finally {
				signal.removeEventListener('abort', cancel);
			}
		},
		loadCandles(selection) {
			return loadCandlesIpc(selection, invokeFn);
		},
		listInstruments(_signal, query) {
			return listInstrumentsIpc(query, invokeFn);
		}
	};
}
