import type { Candle } from '#lib/types/market.ts';

// A provider-confirmed Candle supersedes any forming estimate, including a
// corrected total. Until confirmation, cumulative volume orders snapshots.
export function advancesSnapshot(next: Candle, prior: Candle) {
	return (
		next.openTime > prior.openTime ||
		(next.openTime === prior.openTime &&
			!prior.isClosed &&
			(next.isClosed || next.volume > prior.volume))
	);
}
