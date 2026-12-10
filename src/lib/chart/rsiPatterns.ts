import type { Candle } from '#lib/types/market.ts';

export interface RsiTurningPoint {
	readonly kind: 'low' | 'high';
	readonly index: number;
	readonly openTime: number;
	readonly value: number;
	/** Detection becomes available here; the anchor stays at index. */
	readonly confirmedIndex: number;
}

export interface RsiDivergence {
	readonly direction: 'bullish' | 'bearish';
	readonly label: string;
	readonly from: RsiTurningPoint;
	readonly to: RsiTurningPoint;
}

/** Equal runs use the last Candle, with strict comparison outside the entire run. */
export function confirmedRsiTurningPoints(
	candles: readonly Candle[],
	values: readonly (number | null)[],
	strength: number
): RsiTurningPoint[] {
	const turns: RsiTurningPoint[] = [];
	const available = (i: number) => candles[i]?.isClosed && values[i] != null;
	for (let start = 0; start < candles.length; start++) {
		if (!available(start)) continue;
		const value = values[start]!;
		let end = start;
		while (available(end + 1) && values[end + 1] === value) end++;
		let low = true;
		let high = true;
		for (let offset = 1; offset <= strength; offset++) {
			const left = start - offset;
			const right = end + offset;
			if (!available(left) || !available(right)) {
				low = high = false;
				break;
			}
			low &&= values[left]! > value && values[right]! > value;
			high &&= values[left]! < value && values[right]! < value;
		}
		if (low || high)
			turns.push({
				kind: low ? 'low' : 'high',
				index: end,
				openTime: candles[end].openTime,
				value,
				confirmedIndex: end + strength
			});
		start = end;
	}
	return turns;
}

export function regularRsiDivergences(
	candles: readonly Candle[],
	turns: readonly RsiTurningPoint[],
	maxSpan: number
): RsiDivergence[] {
	const patterns: RsiDivergence[] = [];
	const previous: Partial<Record<RsiTurningPoint['kind'], RsiTurningPoint>> = {};
	for (const to of turns) {
		const from = previous[to.kind];
		previous[to.kind] = to;
		if (!from || to.index - from.index > maxSpan) continue;
		if (candles.slice(from.index, to.index + 1).some((candle) => !candle.isClosed)) continue;
		const bullish = to.kind === 'low';
		const qualifies = bullish
			? candles[to.index].low < candles[from.index].low && to.value > from.value
			: candles[to.index].high > candles[from.index].high && to.value < from.value;
		if (qualifies)
			patterns.push({
				direction: bullish ? 'bullish' : 'bearish',
				label: bullish ? 'Bullish divergence' : 'Bearish divergence',
				from,
				to
			});
	}
	return patterns;
}

export function isValidSwingStrength(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10;
}

export function isValidRsiPatternSpan(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value > 0;
}
