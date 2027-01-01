import { isGapCandle, type Candle } from '#lib/types/market.ts';
import type { RsiThresholds } from './rsi';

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
	const available = (i: number) =>
		Boolean(candles[i] && !isGapCandle(candles[i]) && candles[i].isClosed && values[i] != null);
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
		if (
			candles
				.slice(from.index, to.index + 1)
				.some((candle) => !candle.isClosed || isGapCandle(candle))
		)
			continue;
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

export interface RsiFailureSwing {
	readonly direction: 'bullish' | 'bearish';
	readonly label: string;
	readonly from: RsiTurningPoint;
	readonly rebound: RsiTurningPoint;
	readonly pullback: RsiTurningPoint;
	readonly breakout: { readonly index: number; readonly openTime: number; readonly value: number };
}

/**
 * Each excursion can start only one consecutive low/high/low (or mirrored) triple.
 * All three turns must already be confirmed. Reconstruct the first actual breakout
 * after the final anchor, so early breakouts wait for confirmation without moving anchors.
 */
export function rsiFailureSwings(
	candles: readonly Candle[],
	values: readonly (number | null)[],
	turns: readonly RsiTurningPoint[],
	thresholds: RsiThresholds,
	maxSpan: number
): RsiFailureSwing[] {
	const patterns: RsiFailureSwing[] = [];
	for (let t = 2; t < turns.length; t++) {
		const [from, rebound, pullback] = turns.slice(t - 2, t + 1);
		const bullish = from.kind === 'low';
		const signed = (value: number) => (bullish ? value : 100 - value);
		const threshold = bullish ? thresholds.lower : 100 - thresholds.upper;
		if (
			pullback.kind !== from.kind ||
			rebound.kind === from.kind ||
			signed(from.value) >= threshold ||
			signed(rebound.value) <= threshold ||
			signed(pullback.value) <= threshold
		)
			continue;
		if (
			candles
				.slice(from.index, pullback.index + 1)
				.some((candle) => !candle.isClosed || isGapCandle(candle))
		)
			continue;
		// Strength can filter out a threshold violation as a turning point. Every
		// reading during the pullback must hold through its closed-Candle confirmation.
		if (
			values
				.slice(rebound.index + 1, pullback.confirmedIndex + 1)
				.some((value) => value === null || signed(value) <= threshold)
		)
			continue;
		for (let i = pullback.index + 1; i < candles.length && i - from.index <= maxSpan; i++) {
			// A new turn or a broken pullback loses this consecutive structure.
			if (turns[t + 1] && turns[t + 1].index < i) break;
			if (!candles[i].isClosed || isGapCandle(candles[i]) || values[i] === null) break;
			if (signed(values[i]!) <= signed(pullback.value)) break;
			if (signed(values[i]!) > signed(rebound.value)) {
				patterns.push({
					direction: bullish ? 'bullish' : 'bearish',
					label: bullish ? 'Bullish failure swing' : 'Bearish failure swing',
					from,
					rebound,
					pullback,
					breakout: { index: i, openTime: candles[i].openTime, value: values[i]! }
				});
				break;
			}
		}
	}
	return patterns;
}
