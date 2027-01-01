import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import {
	computePriceTicks,
	fitPriceRange,
	fitPriceRangeCenteredOnPrice,
	formatCandleChange,
	formatPrice
} from './priceScale';

function flatCandles(price: number, count = 5): Candle[] {
	return Array.from({ length: count }, (_, i) => ({
		openTime: 1704067200 + i * 86400,
		open: price,
		high: price,
		low: price,
		close: price,
		volume: 0,
		isClosed: i < count - 1
	}));
}

describe('formatPrice', () => {
	it('applies the sub-$1 4-decimal rule only for US Stocks, preserving configured priceDecimals for crypto', () => {
		expect(formatPrice(0.5, 2, 'crypto')).toBe('0.50');
		expect(formatPrice(0.5, 2)).toBe('0.50');
		expect(formatPrice(0.5, 2, 'us_equity')).toBe('0.5000');
		expect(formatPrice(198.4, 2, 'us_equity')).toBe('198.40');
		expect(formatPrice(0.5, 5, 'crypto')).toBe('0.50000');
	});

	it('targets six significant digits in adaptive mode and keeps tiny nonzero values distinct from zero', () => {
		expect(formatPrice(0.00001234567, undefined, undefined, { adaptive: true })).toBe(
			'0.0000123457'
		);
		expect(formatPrice(1.234567e-8, undefined, undefined, { adaptive: true })).toBe('1.23457e-8');
		expect(formatPrice(-1.234567e-9, undefined, undefined, { adaptive: true })).toBe('-1.23457e-9');
		expect(formatPrice(1e-12, undefined, undefined, { adaptive: true })).toBe('1e-12');
		expect(formatPrice(0, undefined, undefined, { adaptive: true })).toBe('0');
		expect(formatPrice(-0, undefined, undefined, { adaptive: true })).toBe('0');
		expect(formatPrice(123.45678, undefined, undefined, { adaptive: true })).toBe('123.457');
		expect(formatPrice(-10, undefined, undefined, { adaptive: true })).toBe('-10');
		expect(formatPrice(44400.5, undefined, undefined, { adaptive: true })).toBe('44,400.5');
	});

	it('adapts precision to zoom step so tightly zoomed values remain distinguishable', () => {
		const a = formatPrice(100.00012, undefined, undefined, { adaptive: true, step: 0.00002 });
		const b = formatPrice(100.00014, undefined, undefined, { adaptive: true, step: 0.00002 });
		expect(a).toBe('100.00012');
		expect(b).toBe('100.00014');
		expect(a).not.toBe(b);

		const tinyA = formatPrice(1.000001e-8, undefined, undefined, { adaptive: true, step: 1e-14 });
		const tinyB = formatPrice(1.000002e-8, undefined, undefined, { adaptive: true, step: 1e-14 });
		expect(tinyA).not.toBe(tinyB);
	});
});

describe('computePriceTicks adaptive zoom precision', () => {
	it('produces distinct nonzero tick labels for tiny ratios and tightly zoomed ranges', () => {
		const tinyTicks = computePriceTicks(
			0.0000001,
			0.0000002,
			400,
			48,
			'linear',
			undefined,
			undefined,
			true
		);
		expect(tinyTicks.length).toBeGreaterThanOrEqual(2);
		const tinyLabels = new Set(tinyTicks.map((t) => t.label));
		expect(tinyLabels.size).toBe(tinyTicks.length);
		expect(tinyTicks.every((t) => t.label !== '0' && t.label !== '0.000000')).toBe(true);

		const zoomedTicks = computePriceTicks(
			100.0001,
			100.0002,
			400,
			48,
			'linear',
			undefined,
			undefined,
			true
		);
		expect(zoomedTicks.length).toBeGreaterThanOrEqual(2);
		const zoomedLabels = new Set(zoomedTicks.map((t) => t.label));
		expect(zoomedLabels.size).toBe(zoomedTicks.length);
	});

	it('formats signed price ticks crossing zero without negative zero', () => {
		const ticks = computePriceTicks(-10, 10, 400, 48, 'linear', undefined, undefined, true);
		expect(ticks.some((t) => t.price < 0 && t.label.startsWith('-'))).toBe(true);
		expect(ticks.some((t) => t.price === 0 && t.label === '0')).toBe(true);
		expect(ticks.every((t) => t.label !== '-0')).toBe(true);
	});
});

describe('fitPriceRange magnitude-aware flat-series padding', () => {
	it('uses magnitude-aware padding for tiny flat series instead of a fixed 1-unit pad', () => {
		const tiny = fitPriceRange(flatCandles(0.0005), { startIndex: 0, endIndex: 4 }, 0.08, 'linear');
		expect(tiny.min).toBeGreaterThan(0);
		expect(tiny.min).toBeCloseTo(0.000495, 9);
		expect(tiny.max).toBeCloseTo(0.000505, 9);

		const centered = fitPriceRangeCenteredOnPrice(
			flatCandles(0.0005),
			{ startIndex: 0, endIndex: 4 },
			0.0005,
			0.08,
			'linear'
		);
		expect(centered.min).toBeGreaterThan(0);
		expect(centered.max - centered.min).toBeCloseTo(0.00001, 9);
	});

	it('pads flat zero series symmetrically around zero', () => {
		const zeroRange = fitPriceRange(flatCandles(0), { startIndex: 0, endIndex: 4 }, 0.08, 'linear');
		expect(zeroRange.min).toBe(-1);
		expect(zeroRange.max).toBe(1);
	});

	it('preserves negative flat series padding proportional to magnitude', () => {
		const negRange = fitPriceRange(
			flatCandles(-0.02),
			{ startIndex: 0, endIndex: 4 },
			0.08,
			'linear'
		);
		expect(negRange.min).toBeCloseTo(-0.0202, 8);
		expect(negRange.max).toBeCloseTo(-0.0198, 8);
	});
});

describe('formatCandleChange', () => {
	it('shows absolute and percentage change for positive opens', () => {
		expect(formatCandleChange(100, 105, undefined, undefined, { adaptive: true })).toBe(
			'+5 (+5.00%)'
		);
		expect(formatCandleChange(100, 95, undefined, undefined, { adaptive: true })).toBe(
			'-5 (-5.00%)'
		);
		expect(formatCandleChange(44400, 44850, 1, 'crypto')).toBe('+450.0 (+1.01%)');
	});

	it('shows absolute change and an em dash for zero and negative opens', () => {
		expect(formatCandleChange(-10, -5, undefined, undefined, { adaptive: true })).toBe('+5 (—)');
		expect(formatCandleChange(-5, -10, undefined, undefined, { adaptive: true })).toBe('-5 (—)');
		expect(formatCandleChange(0, 5, undefined, undefined, { adaptive: true })).toBe('+5 (—)');
		expect(formatCandleChange(0, -5, undefined, undefined, { adaptive: true })).toBe('-5 (—)');
	});
});
