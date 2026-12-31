import {
	getUtcWeekStartSeconds,
	getUtcMonthStartSeconds,
	TIMEFRAME_SECONDS,
	type Candle,
	type Timeframe
} from '#lib/types/market.ts';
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

export function bucket(time: number, timeframe: Timeframe) {
	if (timeframe === '1W') return getUtcWeekStartSeconds(time);
	if (timeframe === '1M') return getUtcMonthStartSeconds(time);
	return Math.floor(time / TIMEFRAME_SECONDS[timeframe]) * TIMEFRAME_SECONDS[timeframe];
}
