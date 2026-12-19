import { getUtcMonthStartSeconds, getUtcWeekStartSeconds, type Candle } from '#lib/types/market.ts';

interface Coverage {
	start: number;
	end: number;
}

function bucketEnd(start: number, weekly: boolean) {
	if (weekly) return start + 604800;
	const date = new Date(start * 1000);
	return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000;
}

/** Combine REST days with manifest ranges, which include no-trade days. */
function mergeCoverage(daily: readonly Candle[], archive: Coverage[]) {
	const ranges = [
		...archive,
		...daily.map(({ openTime }) => ({ start: openTime, end: openTime + 86400 }))
	];
	const merged: Coverage[] = [];
	for (const { start, end } of ranges.sort((a, b) => a.start - b.start)) {
		const previous = merged.at(-1);
		if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
		else merged.push({ start, end });
	}
	return merged;
}

export function aggregateDaily(
	daily: readonly Candle[],
	timeframe: '1W' | '1M' = '1M',
	now = Date.now() / 1000,
	archive: Coverage[] = []
): Candle[] {
	const weekly = timeframe === '1W';
	const sorted = [...daily].sort((a, b) => a.openTime - b.openTime);
	const ranges = archive.length ? mergeCoverage(sorted, archive) : [];
	const first = ranges[0]?.start ?? sorted[0]?.openTime;
	const buckets: Candle[] = [];
	for (const candle of sorted) {
		const openTime = weekly
			? getUtcWeekStartSeconds(candle.openTime)
			: getUtcMonthStartSeconds(candle.openTime);
		if (weekly && openTime < first) continue;
		const last = buckets.at(-1);
		if (last?.openTime === openTime) {
			last.high = Math.max(last.high, candle.high);
			last.low = Math.min(last.low, candle.low);
			last.close = candle.close;
			last.volume += candle.volume;
			last.isClosed &&= candle.isClosed;
		} else {
			buckets.push({
				...candle,
				openTime,
				isClosed: candle.isClosed && (!weekly || openTime + 604800 <= now)
			});
		}
	}
	if (!ranges.length) return buckets;
	let i = 0;
	return buckets.filter(({ openTime, isClosed }) => {
		if (!isClosed) return true;
		while (i < ranges.length && ranges[i].end <= openTime) i++;
		return ranges[i]?.start <= openTime && bucketEnd(openTime, weekly) <= ranges[i].end;
	});
}
