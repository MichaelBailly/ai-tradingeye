import { isGapCandle, type AssetClass, type Candle } from '#lib/types/market.ts';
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
		if (!c || isGapCandle(c)) continue;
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
		const absHigh = Math.abs(high);
		const fallbackPad = absHigh > 0 ? Math.max(absHigh * 0.01, Number.MIN_VALUE) : 1;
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
	const absAnchor = Math.abs(anchorPrice);
	const halfSpan = rawHalfSpan > 0 ? rawHalfSpan : absAnchor > 0 ? absAnchor * 0.01 : 1;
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

export interface PriceFormatOptions {
	adaptive?: boolean;
	significantDigits?: number;
	step?: number;
}

export function estimatePriceScaleStep(
	min: number,
	max: number,
	plotHeight: number,
	minTickSpacingPx = 48
): number | undefined {
	if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min || plotHeight <= 0) {
		return undefined;
	}
	const targetCount = Math.max(2, Math.floor(plotHeight / minTickSpacingPx));
	return niceStep((max - min) / targetCount);
}

function formatAdaptivePrice(price: number, significantDigits = 6, step?: number): string {
	if (!Number.isFinite(price)) return '—';
	if (price === 0) return '0';

	const sign = price < 0 ? '-' : '';
	const abs = Math.abs(price);
	const exp = Math.floor(Math.log10(abs));

	let stepDecimals = 0;
	if (step !== undefined && Number.isFinite(step) && step > 0) {
		const stepExp = Math.floor(Math.log10(step));
		const mantissa = step / Math.pow(10, stepExp);
		const extra = Math.abs(mantissa - Math.round(mantissa)) > 1e-6 ? 1 : 0;
		stepDecimals = Math.max(0, -stepExp + extra);
	}

	if (abs < 1e-6 || abs >= 1e12) {
		let effectiveSigFigs = significantDigits;
		if (step !== undefined && Number.isFinite(step) && step > 0 && step < abs) {
			const stepExp = Math.floor(Math.log10(step));
			effectiveSigFigs = Math.max(significantDigits, Math.min(12, exp - stepExp + 2));
		}
		const raw = abs.toExponential(Math.max(0, effectiveSigFigs - 1));
		const [mantissaStr, expPart] = raw.split('e');
		const trimmedMantissa = mantissaStr.includes('.')
			? mantissaStr.replace(/\.?0+$/, '')
			: mantissaStr;
		return `${sign}${trimmedMantissa}e${expPart}`;
	}

	const sigDecimals = Math.max(0, significantDigits - 1 - exp);
	const decimals = Math.min(12, Math.max(sigDecimals, stepDecimals));
	const fixed = abs.toFixed(decimals);
	const [intPart, fracPart] = fixed.split('.');
	const formattedInt = intPart.length > 3 ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : intPart;
	const trimmedFrac = fracPart ? fracPart.replace(/0+$/, '') : '';
	return trimmedFrac.length > 0
		? `${sign}${formattedInt}.${trimmedFrac}`
		: `${sign}${formattedInt}`;
}

export function formatPrice(
	price: number,
	priceDecimals?: number,
	assetClass?: AssetClass,
	options?: PriceFormatOptions
): string {
	if (!Number.isFinite(price)) return '—';
	const normalized = price === 0 ? 0 : price;
	const abs = Math.abs(normalized);
	if (priceDecimals !== undefined && Number.isFinite(priceDecimals)) {
		const baseDecimals = Math.max(0, Math.min(20, Math.floor(priceDecimals)));
		const decimals =
			assetClass === 'us_equity' && abs > 0 && abs < 1 && baseDecimals < 4 ? 4 : baseDecimals;
		if (abs >= 1000) {
			return normalized.toLocaleString('en-US', {
				minimumFractionDigits: decimals,
				maximumFractionDigits: decimals
			});
		}
		return normalized.toFixed(decimals);
	}
	if (options?.adaptive || (abs > 0 && abs < 1e-4)) {
		return formatAdaptivePrice(normalized, options?.significantDigits ?? 6, options?.step);
	}
	if (abs >= 1000) {
		return normalized.toLocaleString('en-US', {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1
		});
	}
	if (abs >= 1) {
		return normalized.toFixed(2);
	}
	if (abs >= 0.01) {
		return normalized.toFixed(4);
	}
	return normalized.toFixed(6);
}

export function formatCandleChange(
	open: number,
	close: number,
	priceDecimals?: number,
	assetClass?: AssetClass,
	options?: PriceFormatOptions
): string {
	const diff = close - open;
	const absSign = diff >= 0 ? '+' : '-';
	const absLabel = `${absSign}${formatPrice(Math.abs(diff), priceDecimals, assetClass, options)}`;
	if (open > 0) {
		const pct = (diff / open) * 100;
		const pctSign = pct >= 0 ? '+' : '';
		return `${absLabel} (${pctSign}${pct.toFixed(2)}%)`;
	}
	return `${absLabel} (—)`;
}

export function computePriceTicks(
	min: number,
	max: number,
	plotHeight: number,
	minTickSpacingPx = 48,
	mode: PriceScaleMode = 'linear',
	priceDecimals?: number,
	assetClass?: AssetClass,
	adaptive = false
): PriceTick[] {
	if (plotHeight <= 0 || max <= min) return [];

	if (mode === 'log') {
		return computeLogPriceTicks(
			min,
			max,
			plotHeight,
			minTickSpacingPx,
			priceDecimals,
			assetClass,
			adaptive
		);
	}

	const targetCount = Math.max(2, Math.floor(plotHeight / minTickSpacingPx));
	const step = niceStep((max - min) / targetCount);
	const firstTick = Math.ceil(min / step) * step;
	const formatOptions: PriceFormatOptions | undefined = adaptive
		? { adaptive: true, step }
		: undefined;

	const ticks: PriceTick[] = [];
	for (let rawPrice = firstTick; rawPrice <= max + step * 1e-9; rawPrice += step) {
		const price = Math.abs(rawPrice) < step * 1e-9 ? 0 : rawPrice;
		const y = priceToY(price, min, max, plotHeight, 'linear');
		if (y < 10 || y > plotHeight - 10) continue;
		ticks.push({
			price,
			y,
			label: formatPrice(price, priceDecimals, assetClass, formatOptions)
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
	assetClass?: AssetClass,
	adaptive = false
): PriceTick[] {
	const safeMin = Math.max(min, MIN_LOG_PRICE);
	const safeMax = Math.max(max, safeMin * (1 + 1e-9));
	const logRatio = Math.log10(safeMax / safeMin);

	const candidates: number[] = [];
	let linearStep: number | undefined;

	if (logRatio < 0.4) {
		// Narrow range (< 2.5x): nice linear steps mapped onto the log axis
		const targetCount = Math.max(2, Math.floor(plotHeight / minTickSpacingPx));
		const step = niceStep((safeMax - safeMin) / targetCount);
		linearStep = step;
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

	const formatOptions: PriceFormatOptions | undefined = adaptive
		? { adaptive: true, step: linearStep }
		: undefined;
	const ticks: PriceTick[] = [];
	let lastY = Infinity;

	for (const price of candidates) {
		const y = priceToY(price, safeMin, safeMax, plotHeight, 'log');
		if (y < 10 || y > plotHeight - 10) continue;
		if (Math.abs(lastY - y) < minTickSpacingPx * 0.75) continue;
		ticks.push({
			price,
			y,
			label: formatPrice(price, priceDecimals, assetClass, formatOptions)
		});
		lastY = y;
	}

	return ticks;
}
