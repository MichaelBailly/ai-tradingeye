import type { Candle } from '#lib/types/market.ts';

export function isValidRsiLength(length: unknown): length is number {
	return typeof length === 'number' && Number.isInteger(length) && length >= 1 && length <= 500;
}

/** Rebuild from history so replacing a Forming Candle never advances smoothing twice. */
export function calculateRsi(candles: readonly Candle[], length: number): (number | null)[] {
	const values: (number | null)[] = Array<number | null>(candles.length).fill(null);
	let gain = 0;
	let loss = 0;
	for (let i = 1; i < candles.length; i++) {
		const change = candles[i].close - candles[i - 1].close;
		const up = Math.max(0, change);
		const down = Math.max(0, -change);
		if (i <= length) {
			gain += up / length;
			loss += down / length;
		} else {
			gain = (gain * (length - 1) + up) / length;
			loss = (loss * (length - 1) + down) / length;
		}
		if (i >= length)
			values[i] =
				gain === 0 && loss === 0
					? 50
					: loss === 0
						? 100
						: gain === 0
							? 0
							: 100 - 100 / (1 + gain / loss);
	}
	return values;
}
