import type { AssetClass, Candle } from '#lib/types/market.ts';
import type { PriceScaleMode, PriceTick, ViewportIndexSlice } from './types';

const MIN_LOG_PRICE = 1e-12;
const DEFAULT_LOG_FALLBACK_PAD = 0.02;

export function fitPriceRange(
	candles: readonly Candle[],
	viewportRange: ViewportIndexSlice,
	paddingRatio = 0.08,
	mode: PriceScaleMode = 'linear'
): { min: number; max: number } {
	if (candles.length === 0 || viewportRange.endIndex < viewportRange.startIndex) {
		return mode === 'log' ? { min: 1, max: 100 } : { min: 0, max: 100 };
	}

	let low = Infinity;
	let high = -Infinity;

	for (let i = viewportRange.startIndex; i <= viewportRange.endIndex; i++) {
		const c = candles[i];
		if (!c) continue;
		if (mode === 'log') {
			if (c.low > 0 && c.low < low) low = c.low;
			if (c.high > 0 && c.high > high) high = c.high;
		} else {
			if (c.low < low) low = c.low;
			if (c.high > high) high = c.high;
		}
	}

	if (!Number.isFinite(low) || !Number.isFinite(high)) {
		return mode === 'log' ? { min: 1, max: 100 } : { min: 0, max: 100 };
	}

	if (mode === 'log') {
		const safeLow = Math.max(low, MIN_LOG_PRICE);
		const safeHigh = Math.max(high, safeLow);
		const logLow = Math.log(safeLow);
		const logHigh = Math.log(safeHigh);
		const logSpan = logHigh - logLow;

		if (logSpan <= 0) {
			return {
				min: Math.exp(logLow - DEFAULT_LOG_FALLBACK_PAD),
				max: Math.exp(logHigh + DEFAULT_LOG_FALLBACK_PAD)
			};
		}

		const pad = logSpan * paddingRatio;
		return {
			min: Math.exp(logLow - pad),
			max: Math.exp(logHigh + pad)
		};
	}

	const span = high - low;
	if (span <= 0) {
		const fallbackPad = Math.max(Math.abs(high) * 0.01, 1);
		return { min: low - fallbackPad, max: high + fallbackPad };
	}

	const pad = span * paddingRatio;
	return { min: low - pad, max: high + pad };
}

export function fitPriceRangeCenteredOnPrice(
	candles: readonly Candle[],
	viewportRange: ViewportIndexSlice,
	anchorPrice: number,
	paddingRatio = 0.08,
	mode: PriceScaleMode = 'linear'
): { min: number; max: number } {
	const fitted = fitPriceRange(candles, viewportRange, paddingRatio, mode);
	if (
		candles.length === 0 ||
		viewportRange.endIndex < viewportRange.startIndex ||
		!Number.isFinite(anchorPrice)
	) {
		return fitted;
	}

	if (mode === 'log') {
		const safeAnchor = Math.max(anchorPrice, MIN_LOG_PRICE);
		const logAnchor = Math.log(safeAnchor);
		const logMin = Math.log(Math.max(fitted.min, MIN_LOG_PRICE));
		const logMax = Math.log(Math.max(fitted.max, MIN_LOG_PRICE));
		const halfLogSpan = Math.max(logMax - logAnchor, logAnchor - logMin, DEFAULT_LOG_FALLBACK_PAD);
		return {
			min: Math.exp(logAnchor - halfLogSpan),
			max: Math.exp(logAnchor + halfLogSpan)
		};
	}

	const rawHalfSpan = Math.max(fitted.max - anchorPrice, anchorPrice - fitted.min);
	const halfSpan = rawHalfSpan > 0 ? rawHalfSpan : Math.max(Math.abs(anchorPrice) * 0.01, 1e-6);
	return {
		min: anchorPrice - halfSpan,
		max: anchorPrice + halfSpan
	};
}

export function priceToY(
	price: number,
	min: number,
	max: number,
	plotHeight: number,
	mode: PriceScaleMode = 'linear'
): number {
	if (plotHeight <= 0 || max <= min) return 0;
	if (mode === 'log') {
		const safeMin = Math.max(min, MIN_LOG_PRICE);
		const safeMax = Math.max(max, safeMin * (1 + 1e-9));
		const safePrice = Math.max(price, MIN_LOG_PRICE);
		const ratio =
			(Math.log(safePrice) - Math.log(safeMin)) / (Math.log(safeMax) - Math.log(safeMin));
		return plotHeight * (1 - ratio);
	}
	const ratio = (price - min) / (max - min);
	return plotHeight * (1 - ratio);
}

export function yToPrice(
	y: number,
	min: number,
	max: number,
	plotHeight: number,
	mode: PriceScaleMode = 'linear'
): number {
	if (plotHeight <= 0 || max <= min) return min;
	const ratio = 1 - y / plotHeight;
	if (mode === 'log') {
		const safeMin = Math.max(min, MIN_LOG_PRICE);
		const safeMax = Math.max(max, safeMin * (1 + 1e-9));
		const logMin = Math.log(safeMin);
		const logMax = Math.log(safeMax);
		return Math.exp(logMin + ratio * (logMax - logMin));
	}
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

export function formatPrice(
	price: number,
	priceDecimals?: number,
	assetClass?: AssetClass
): string {
	const abs = Math.abs(price);
	if (priceDecimals !== undefined && Number.isFinite(priceDecimals)) {
		const baseDecimals = Math.max(0, Math.min(20, Math.floor(priceDecimals)));
		const decimals =
			assetClass === 'us_equity' && abs > 0 && abs < 1 && baseDecimals < 4 ? 4 : baseDecimals;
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
	mode: PriceScaleMode = 'linear',
	priceDecimals?: number,
	assetClass?: AssetClass
): PriceTick[] {
	if (plotHeight <= 0 || max <= min) return [];

	if (mode === 'log') {
		return computeLogPriceTicks(min, max, plotHeight, minTickSpacingPx, priceDecimals, assetClass);
	}

	const targetCount = Math.max(2, Math.floor(plotHeight / minTickSpacingPx));
	const step = niceStep((max - min) / targetCount);
	const firstTick = Math.ceil(min / step) * step;

	const ticks: PriceTick[] = [];
	for (let price = firstTick; price <= max; price += step) {
		const y = priceToY(price, min, max, plotHeight, 'linear');
		if (y < 10 || y > plotHeight - 10) continue;
		ticks.push({
			price,
			y,
			label: formatPrice(price, priceDecimals, assetClass)
		});
	}

	return ticks;
}

const LOG_DECADE_MULTIPLIERS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];

function computeLogPriceTicks(
	min: number,
	max: number,
	plotHeight: number,
	minTickSpacingPx: number,
	priceDecimals?: number,
	assetClass?: AssetClass
): PriceTick[] {
	const safeMin = Math.max(min, MIN_LOG_PRICE);
	const safeMax = Math.max(max, safeMin * (1 + 1e-9));
	const logRatio = Math.log10(safeMax / safeMin);

	const candidates: number[] = [];

	if (logRatio < 0.4) {
		// Narrow range (< 2.5x): nice linear steps mapped onto the log axis
		const targetCount = Math.max(2, Math.floor(plotHeight / minTickSpacingPx));
		const step = niceStep((safeMax - safeMin) / targetCount);
		const firstTick = Math.ceil(safeMin / step) * step;
		for (let price = firstTick; price <= safeMax; price += step) {
			if (price > 0) candidates.push(price);
		}
	} else {
		const startDecade = Math.floor(Math.log10(safeMin));
		const endDecade = Math.ceil(Math.log10(safeMax));
		for (let decade = startDecade; decade <= endDecade; decade++) {
			const base = Math.pow(10, decade);
			for (const mult of LOG_DECADE_MULTIPLIERS) {
				const price = mult * base;
				if (price >= safeMin && price <= safeMax) {
					candidates.push(price);
				}
			}
		}
	}

	const ticks: PriceTick[] = [];
	let lastY = Infinity;

	for (const price of candidates) {
		const y = priceToY(price, safeMin, safeMax, plotHeight, 'log');
		if (y < 10 || y > plotHeight - 10) continue;
		if (Math.abs(lastY - y) < minTickSpacingPx * 0.75) continue;
		ticks.push({
			price,
			y,
			label: formatPrice(price, priceDecimals, assetClass)
		});
		lastY = y;
	}

	return ticks;
}
