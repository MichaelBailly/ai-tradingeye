import {
	getUtcWeekStartSeconds,
	getUtcMonthStartSeconds,
	TIMEFRAME_SECONDS,
	type Candle,
	type Timeframe
} from '#lib/types/market.ts';
export type OkxInterval = Timeframe | '15m';
export const OKX_BARS: Record<OkxInterval, string> = {
	'15m': '15m',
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

export function constituent(timeframe: Timeframe) {
	if (timeframe === '1W' || timeframe === '1M') return '1D';
	if (timeframe === '1H') return '15m';
	return '1H';
}
export function stepSeconds(source: ReturnType<typeof constituent>) {
	return source === '15m' ? 900 : TIMEFRAME_SECONDS[source];
}
export function bucket(time: number, timeframe: OkxInterval) {
	if (timeframe === '15m') return Math.floor(time / 900) * 900;
	if (timeframe === '1W') return getUtcWeekStartSeconds(time);
	if (timeframe === '1M') return getUtcMonthStartSeconds(time);
	return Math.floor(time / TIMEFRAME_SECONDS[timeframe]) * TIMEFRAME_SECONDS[timeframe];
}

export function aggregate(parts: Candle[], step: number, timeframe: Timeframe, now: number) {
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
