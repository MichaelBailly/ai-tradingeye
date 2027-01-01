import { isGapCandle, type Candle } from '#lib/types/market.ts';

export interface BollingerSettings {
	length: number;
	multiplier: number;
}

export interface BollingerValue {
	upper: number;
	middle: number;
	lower: number;
}

export function isValidBollingerLength(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 500;
}

export function isValidBollingerMultiplier(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isFinite(value) &&
		value >= 0.1 &&
		value <= 10 &&
		Math.abs(value * 10 - Math.round(value * 10)) < 1e-10
	);
}

/** Rebuild complete windows, including the Forming Candle, from all loaded history. */
export function calculateBollinger(
	candles: readonly Candle[],
	{ length, multiplier }: BollingerSettings
): (BollingerValue | null)[] {
	const values: (BollingerValue | null)[] = Array<BollingerValue | null>(candles.length).fill(null);
	if (!isValidBollingerLength(length) || !isValidBollingerMultiplier(multiplier)) return values;
	for (let i = length - 1; i < candles.length; i++) {
		let hasGap = false;
		for (let j = i - length + 1; j <= i; j++) {
			if (isGapCandle(candles[j])) {
				hasGap = true;
				break;
			}
		}
		if (hasGap) continue;
		// Offset prices before summing to avoid cancellation for nearly flat high prices.
		const origin = candles[i].close;
		let sum = 0;
		for (let j = i - length + 1; j <= i; j++) sum += candles[j].close - origin;
		const meanOffset = sum / length;
		let squaredDeviations = 0;
		for (let j = i - length + 1; j <= i; j++)
			squaredDeviations += (candles[j].close - origin - meanOffset) ** 2;
		const middle = origin + meanOffset;
		const offset = multiplier * Math.sqrt(squaredDeviations / length);
		values[i] = { upper: middle + offset, middle, lower: middle - offset };
	}
	return values;
}
