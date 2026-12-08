import type { Candle } from '#lib/types/market.ts';
import type { PriceTick, VisibleRange } from './types';

export function fitPriceRange(
	candles: readonly Candle[],
	visibleRange: VisibleRange,
	paddingRatio = 0.08
): { min: number; max: number } {
	if (candles.length === 0 || visibleRange.endIndex < visibleRange.startIndex) {
		return { min: 0, max: 100 };
	}

	let low = Infinity;
	let high = -Infinity;

	for (let i = visibleRange.startIndex; i <= visibleRange.endIndex; i++) {
		const c = candles[i];
		if (!c) continue;
		if (c.low < low) low = c.low;
		if (c.high > high) high = c.high;
	}

	if (!Number.isFinite(low) || !Number.isFinite(high)) {
		return { min: 0, max: 100 };
	}

	const span = high - low;
	if (span <= 0) {
		const fallbackPad = Math.max(Math.abs(high) * 0.01, 1);
		return { min: low - fallbackPad, max: high + fallbackPad };
	}

	const pad = span * paddingRatio;
	return { min: low - pad, max: high + pad };
}

export function priceToY(price: number, min: number, max: number, plotHeight: number): number {
	if (plotHeight <= 0 || max <= min) return 0;
	const ratio = (price - min) / (max - min);
	return plotHeight * (1 - ratio);
}

export function yToPrice(y: number, min: number, max: number, plotHeight: number): number {
	if (plotHeight <= 0 || max <= min) return min;
	const ratio = 1 - y / plotHeight;
	return min + ratio * (max - min);
}

function niceStep(rawStep: number): number {
	if (rawStep <= 0 || !Number.isFinite(rawStep)) return 1;
	const exponent = Math.floor(Math.log10(rawStep));
	const base = Math.pow(10, exponent);
	const fraction = rawStep / base;

	if (fraction <= 1) return 1 * base;
	if (fraction <= 2) return 2 * base;
	if (fraction <= 5) return 5 * base;
	return 10 * base;
}

export function formatPrice(price: number, priceDecimals?: number): string {
	const abs = Math.abs(price);
	if (priceDecimals !== undefined && Number.isFinite(priceDecimals)) {
		const decimals = Math.max(0, Math.min(20, Math.floor(priceDecimals)));
		if (abs >= 1000) {
			return price.toLocaleString('en-US', {
				minimumFractionDigits: decimals,
				maximumFractionDigits: decimals
			});
		}
		return price.toFixed(decimals);
	}
	if (abs >= 1000) {
		return price.toLocaleString('en-US', {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1
		});
	}
	if (abs >= 1) {
		return price.toFixed(2);
	}
	if (abs >= 0.01) {
		return price.toFixed(4);
	}
	return price.toFixed(6);
}

export function computePriceTicks(
	min: number,
	max: number,
	plotHeight: number,
	minTickSpacingPx = 48,
	priceDecimals?: number
): PriceTick[] {
	if (plotHeight <= 0 || max <= min) return [];

	const targetCount = Math.max(2, Math.floor(plotHeight / minTickSpacingPx));
	const step = niceStep((max - min) / targetCount);
	const firstTick = Math.ceil(min / step) * step;

	const ticks: PriceTick[] = [];
	for (let price = firstTick; price <= max; price += step) {
		const y = priceToY(price, min, max, plotHeight);
		if (y < 10 || y > plotHeight - 10) continue;
		ticks.push({
			price,
			y,
			label: formatPrice(price, priceDecimals)
		});
	}

	return ticks;
}
