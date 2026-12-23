import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import { expect, it } from 'vitest';
import { ChartController } from './controller';
import type { Candle } from '#lib/types/market.ts';

function candles(prices: number[]): Candle[] {
	return prices.map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		close,
		high: close,
		low: close,
		volume: 1,
		isClosed: i < prices.length - 1
	}));
}

it('exposes population bands at the Nth Candle and replaces Forming Candle values', () => {
	const chart = new ChartController(testDrawingEditing({ instrument: '' }));
	chart.resize(900, 500);
	chart.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		bollinger: { enabled: true, length: 2, multiplier: 2 }
	});
	chart.setCandles(candles([1, 3]));
	expect(chart.getRenderState().bollinger?.values).toEqual([
		null,
		{ upper: 4, middle: 2, lower: 0 }
	]);
	chart.updateCandlesLive(candles([1, 5]));
	expect(chart.getRenderState().bollinger?.values[1]).toEqual({ upper: 7, middle: 3, lower: -1 });
});

it('keeps calculations independent of navigation and RSI, with complete flat windows at parameter limits', () => {
	const chart = new ChartController(testDrawingEditing({ instrument: '' }));
	chart.resize(900, 500);
	for (const settings of [
		{ length: 2, multiplier: 0.1 },
		{ length: 500, multiplier: 10 }
	]) {
		chart.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, ...settings }
		});
		chart.setCandles(candles(Array<number>(settings.length).fill(10)));
		const values = chart.getRenderState().bollinger!.values;
		expect(values.slice(0, -1)).toEqual(Array(settings.length - 1).fill(null));
		expect(values.at(-1)).toEqual({ upper: 10, middle: 10, lower: 10 });
		chart.interact({ type: 'keydown', key: 'ArrowLeft' });
		chart.interact({
			type: 'wheel',
			x: 200,
			y: 100,
			deltaX: 0,
			deltaY: -120,
			deltaMode: 0,
			ctrlKey: false
		});
		chart.stepAnimation(100);
		chart.applyIndicatorSettings({
			rsi: { enabled: true, length: 14 },
			bollinger: { enabled: true, ...settings }
		});
		expect(chart.getRenderState().bollinger!.values).toEqual(values);
		chart.applyIndicatorSettings({
			rsi: { enabled: true, length: 14 },
			bollinger: { enabled: false, ...settings }
		});
		expect(chart.getRenderState().rsi).not.toBeNull();
	}
});

it('rebuilds bands on rollover, replacement history and Timeframe changes without stale values', () => {
	const chart = new ChartController(testDrawingEditing({ instrument: '' }));
	chart.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		bollinger: { enabled: true, length: 2, multiplier: 2 }
	});
	chart.setCandles(candles([1, 3]));
	chart.updateCandlesLive(candles([1, 3, 5]));
	expect(chart.getRenderState().bollinger!.values.at(-1)).toEqual({
		upper: 6,
		middle: 4,
		lower: 2
	});
	chart.setCandles(candles([10, 10]));
	expect(chart.getRenderState().bollinger!.values.at(-1)).toEqual({
		upper: 10,
		middle: 10,
		lower: 10
	});
	chart.switchCandlesForTimeframe(candles([100]), '1M');
	expect(chart.getRenderState().bollinger!.values).toEqual([null]);
	chart.setCandles([]);
	expect(chart.getRenderState().bollinger!.values).toEqual([]);
});

it('fits visible band extrema, excludes nonpositive log values, and preserves manual scaling', () => {
	const chart = new ChartController(testDrawingEditing({ instrument: '' }));
	chart.resize(900, 500);
	chart.setCandles(candles([1, 5]));
	chart.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		bollinger: { enabled: true, length: 2, multiplier: 2 }
	});
	let state = chart.getRenderState();
	expect(state.priceScale.min).toBeLessThan(-1);
	expect(state.priceScale.max).toBeGreaterThan(7);
	chart.setAutoFit(false);
	const manual = chart.getRenderState().priceScale;
	chart.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		bollinger: { enabled: true, length: 2, multiplier: 10 }
	});
	expect(chart.getRenderState().priceScale).toEqual(manual);
	chart.setPriceScaleMode('log');
	chart.setAutoFit(true);
	state = chart.getRenderState();
	expect(state.priceScale.min).toBeGreaterThan(0);
	expect(state.priceScale.max).toBeGreaterThan(23);
	expect(state.bollinger!.values.at(-1)?.lower).toBe(-17);
});

import { loadBollingerPreferences, saveBollingerPreferences } from './preferences';

it('persists global settings and falls back per field for invalid saved preferences', () => {
	let saved: string | null = null;
	const storage = {
		getItem: () => saved,
		setItem: (_key: string, value: string) => {
			saved = value;
		}
	};
	expect(loadBollingerPreferences(storage)).toEqual({ enabled: false, length: 20, multiplier: 2 });
	saveBollingerPreferences({ enabled: true, length: 500, multiplier: 0.1 }, storage);
	expect(loadBollingerPreferences(storage)).toEqual({
		enabled: true,
		length: 500,
		multiplier: 0.1
	});
	for (const invalid of [
		'null',
		'[]',
		'broken',
		'{"enabled":"yes","length":1,"multiplier":2.25}'
	]) {
		saved = invalid;
		expect(loadBollingerPreferences(storage)).toEqual({
			enabled: false,
			length: 20,
			multiplier: 2
		});
	}
	const blocked = {
		getItem: () => {
			throw Error('blocked');
		},
		setItem: () => {
			throw Error('blocked');
		}
	};
	expect(loadBollingerPreferences(blocked)).toEqual({ enabled: false, length: 20, multiplier: 2 });
	expect(() =>
		saveBollingerPreferences({ enabled: true, length: 20, multiplier: 2 }, blocked)
	).not.toThrow();
});

import {
	calculateBollinger,
	isValidBollingerLength,
	isValidBollingerMultiplier
} from './bollinger';

it('matches a known population example with mean 5 and standard deviation 2', () => {
	const values = calculateBollinger(candles([2, 4, 4, 4, 5, 5, 7, 9]), {
		length: 8,
		multiplier: 2
	});
	expect(values.slice(0, 7)).toEqual(Array(7).fill(null));
	expect(values[7]).toEqual({ upper: 9, middle: 5, lower: 1 });
});

it('rejects unsupported lengths and multiplier increments and retains the last valid controller settings', () => {
	const chart = new ChartController(testDrawingEditing({ instrument: '' }));
	chart.setCandles(candles([1, 3]));
	chart.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		bollinger: { enabled: true, length: 2, multiplier: 2 }
	});
	const before = chart.getRenderState().bollinger;
	for (const length of [1, 501, 2.5, NaN, Infinity]) {
		expect(isValidBollingerLength(length)).toBe(false);
		chart.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, length, multiplier: 2 }
		});
		expect(chart.getRenderState().bollinger).toEqual(before);
	}
	for (const multiplier of [0, 10.1, 2.25, NaN, Infinity]) {
		expect(isValidBollingerMultiplier(multiplier)).toBe(false);
		chart.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, length: 2, multiplier }
		});
		expect(chart.getRenderState().bollinger).toEqual(before);
	}
});
