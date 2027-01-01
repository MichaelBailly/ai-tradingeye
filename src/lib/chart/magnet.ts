import type { DrawingPoint } from '#lib/types/drawings.ts';
import type { ChartRenderState } from '#lib/chart/types.ts';
import { priceToY } from '#lib/chart/priceScale.ts';
import { indexToX, xToIndex } from '#lib/chart/timeScale.ts';
import { isGapCandle } from '#lib/types/market.ts';

export interface MagnetMode {
	enabled: boolean;
	strength: 'weak' | 'strong';
}

export const DEFAULT_MAGNET_MODE: Readonly<MagnetMode> = { enabled: false, strength: 'weak' };

export interface MagnetTarget extends DrawingPoint {
	x: number;
	y: number;
	candleIndex: number;
}

/** Only the rounded Drawing slot is eligible; projected slots never borrow a Candle. */
export function resolveMagnetTarget(
	pointer: { x: number; y: number },
	state: ChartRenderState,
	strength: MagnetMode['strength']
): MagnetTarget | null {
	const { layout, viewport, candles, priceScale } = state;
	if (
		pointer.x < 0 ||
		pointer.x >= layout.plotWidth ||
		pointer.y < 0 ||
		pointer.y >= layout.plotHeight
	)
		return null;
	const candleIndex = Math.round(xToIndex(pointer.x, viewport, layout.plotWidth));
	const candle = candles[candleIndex];
	if (!candle || isGapCandle(candle)) return null;
	const x = indexToX(candleIndex, viewport, layout.plotWidth);
	if (x < 0 || x >= layout.plotWidth) return null;
	let target: MagnetTarget | null = null;
	let distance = Infinity;
	// Strict improvement preserves the specified high, low, open, close tie order.
	for (const rawPrice of [candle.high, candle.low, candle.open, candle.close]) {
		if (!Number.isFinite(rawPrice) || (priceScale.mode === 'log' && rawPrice <= 0)) continue;
		const price = rawPrice === 0 ? 0 : rawPrice;
		const y = priceToY(price, priceScale.min, priceScale.max, layout.plotHeight, priceScale.mode);
		if (!Number.isFinite(y) || y < 0 || y >= layout.plotHeight) continue;
		const nextDistance = Math.abs(y - pointer.y);
		if (nextDistance < distance) {
			distance = nextDistance;
			target = { x, y, price, time: candle.openTime, candleIndex };
		}
	}
	return strength === 'weak' && distance > 10 ? null : target;
}
