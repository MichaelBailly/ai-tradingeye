import {
	getUtcMonthStartSeconds,
	getUtcWeekStartSeconds,
	isAlpacaStock,
	type Timeframe
} from '#lib/types/market.ts';

const NY_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
	timeZone: 'America/New_York',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit'
});

function getNyCalendarDateUtcStartSeconds(openTimeSeconds: number): number {
	// Exact UTC midnight timestamps already encode their calendar date (e.g. UTC-anchored fixtures).
	if (openTimeSeconds % 86400 === 0) {
		return openTimeSeconds;
	}
	const parts = NY_DATE_FORMATTER.formatToParts(new Date(openTimeSeconds * 1000));
	let year = 0;
	let month = 1;
	let day = 1;
	for (const part of parts) {
		if (part.type === 'year') year = Number(part.value);
		else if (part.type === 'month') month = Number(part.value);
		else if (part.type === 'day') day = Number(part.value);
	}
	return Math.floor(Date.UTC(year, month - 1, day) / 1000);
}

/**
 * Returns the canonical UTC bucket open time (Unix seconds) used to match
 * Chart Expression constituents across differing market calendars (ADR-0025):
 * - 1H / 4H: UTC bucket start
 * - 1D: calendar date (Stock America/New_York trading date, Pair UTC date)
 * - 1W: Monday-based calendar week start
 * - 1M: calendar month start
 */
export function getExpressionPeriodOpenTime(
	instrumentId: string,
	openTimeSeconds: number,
	timeframe: Timeframe
): number {
	switch (timeframe) {
		case '1H':
			return Math.floor(openTimeSeconds / 3600) * 3600;
		case '4H':
			return Math.floor(openTimeSeconds / 14400) * 14400;
		case '1D':
			return isAlpacaStock(instrumentId)
				? getNyCalendarDateUtcStartSeconds(openTimeSeconds)
				: Math.floor(openTimeSeconds / 86400) * 86400;
		case '1W': {
			const dayStart = isAlpacaStock(instrumentId)
				? getNyCalendarDateUtcStartSeconds(openTimeSeconds)
				: Math.floor(openTimeSeconds / 86400) * 86400;
			return getUtcWeekStartSeconds(dayStart);
		}
		case '1M': {
			const dayStart = isAlpacaStock(instrumentId)
				? getNyCalendarDateUtcStartSeconds(openTimeSeconds)
				: Math.floor(openTimeSeconds / 86400) * 86400;
			return getUtcMonthStartSeconds(dayStart);
		}
	}
}
