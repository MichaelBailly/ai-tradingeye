import type { AlpacaDataFeed } from './config.ts';

export const ALPACA_WS_BASE_URL = 'wss://stream.data.alpaca.markets/v2';

export function getAlpacaWsUrl(feed: AlpacaDataFeed): string {
	return `${ALPACA_WS_BASE_URL}/${feed}`;
}

export type AlpacaWsBarKind = 'bar' | 'updatedBar' | 'dailyBar';

export interface AlpacaWsBar {
	kind: AlpacaWsBarKind;
	symbol: string;
	/** UTC open time in Unix seconds */
	openTime: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
}

export type AlpacaWsControlMessage =
	| { type: 'connected' }
	| { type: 'authenticated' }
	| {
			type: 'subscription';
			bars: string[];
			updatedBars: string[];
			dailyBars: string[];
			complete: boolean;
	  }
	| { type: 'error'; code: number; msg: string };

export interface ParsedAlpacaWsMessages {
	bars: AlpacaWsBar[];
	controls: AlpacaWsControlMessage[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function toStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === 'string');
}

const BAR_TYPE_MAP: Record<string, AlpacaWsBarKind> = {
	b: 'bar',
	u: 'updatedBar',
	d: 'dailyBar'
};

export function parseAlpacaWsMessages(raw: string): ParsedAlpacaWsMessages {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { bars: [], controls: [] };
	}

	if (!Array.isArray(parsed)) {
		return { bars: [], controls: [] };
	}

	const bars: AlpacaWsBar[] = [];
	const controls: AlpacaWsControlMessage[] = [];

	for (const entry of parsed) {
		if (!isRecord(entry) || typeof entry.T !== 'string') continue;

		if (entry.T === 'success') {
			if (entry.msg === 'connected') controls.push({ type: 'connected' });
			else if (entry.msg === 'authenticated') controls.push({ type: 'authenticated' });
			continue;
		}

		if (entry.T === 'subscription') {
			controls.push({
				type: 'subscription',
				complete: ['bars', 'updatedBars', 'dailyBars'].every(
					(stream) =>
						Array.isArray(entry[stream]) &&
						entry[stream].every((symbol) => typeof symbol === 'string')
				),
				bars: toStringArray(entry.bars),
				updatedBars: toStringArray(entry.updatedBars),
				dailyBars: toStringArray(entry.dailyBars)
			});
			continue;
		}

		if (entry.T === 'error') {
			const code = isFiniteNumber(entry.code) ? entry.code : 0;
			const msg = typeof entry.msg === 'string' ? entry.msg : 'Alpaca WebSocket error';
			controls.push({ type: 'error', code, msg });
			continue;
		}

		const kind = BAR_TYPE_MAP[entry.T];
		if (!kind) continue;

		if (typeof entry.S !== 'string' || typeof entry.t !== 'string') continue;
		if (
			!isFiniteNumber(entry.o) ||
			!isFiniteNumber(entry.h) ||
			!isFiniteNumber(entry.l) ||
			!isFiniteNumber(entry.c) ||
			!isFiniteNumber(entry.v)
		) {
			continue;
		}

		const openMs = Date.parse(entry.t);
		if (!Number.isFinite(openMs)) continue;

		bars.push({
			kind,
			symbol: entry.S,
			openTime: Math.floor(openMs / 1000),
			open: entry.o,
			high: entry.h,
			low: entry.l,
			close: entry.c,
			volume: entry.v
		});
	}

	return { bars, controls };
}
