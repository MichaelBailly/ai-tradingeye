import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { DEFAULT_RSI_APPEARANCE } from '#lib/indicators/appearance.ts';
import {
	DEFAULT_APPLIED_INDICATOR_SETTINGS,
	type AppliedIndicatorSettings
} from '#lib/indicators/appliedSettings.ts';
import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { ChartController } from './controller';

// Wilder's published worksheet closes (rounded prices, full-precision RSI expected).
const closes = [
	44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28,
	46.28, 46.0, 46.03, 46.41, 46.22, 45.64, 46.21
];
function candles(prices = closes): Candle[] {
	return prices.map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		high: close + 1,
		low: close - 1,
		close,
		volume: 100,
		isClosed: i < prices.length - 1
	}));
}
function chart(prices = closes) {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.resize(900, 500);
	controller.setCandles(candles(prices));
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 14 }
	});
	return controller;
}
describe('ChartController RSI', () => {
	it('exposes Wilder seed and recursive readings from all history', () => {
		const controller = chart();
		const values = controller.getRenderState().rsi!.values;
		expect(values.slice(0, 14)).toEqual(Array(14).fill(null));
		expect(values[14]).toBeCloseTo(70.4641350211, 8);
		expect(values[15]).toBeCloseTo(66.2496185536, 8);
		expect(values[20]).toBeCloseTo(62.88071831, 7);
		controller.interact({ type: 'keydown', key: 'ArrowLeft' });
		controller.interact({
			type: 'wheel',
			x: 250,
			y: 100,
			deltaX: 0,
			deltaY: -120,
			deltaMode: 0,
			ctrlKey: false
		});
		controller.stepAnimation(100);
		expect(controller.getRenderState().rsi!.values).toEqual(values);
	});
});

// These fixtures have independently known outcomes: no changes, gains only, losses only.
describe('RSI history and live updates', () => {
	it.each([[], [10], Array<number>(14).fill(10)].map((prices) => ({ prices })))(
		'keeps unavailable history valid ($prices)',
		({ prices }) => {
			expect(chart(prices).getRenderState().rsi!.values).toEqual(prices.map(() => null));
		}
	);
	it.each([
		[Array<number>(15).fill(10), 50],
		[Array.from({ length: 15 }, (_, i) => i + 1), 100],
		[Array.from({ length: 15 }, (_, i) => 20 - i), 0]
	])('handles a one-directional or flat series', (prices, expected) => {
		expect(chart(prices).getRenderState().rsi!.values[14]).toBe(expected);
	});
	it('replaces provisional readings without extra smoothing and follows rollover', () => {
		const controller = chart(closes.slice(0, 15));
		const initialViewport = controller.getRenderState().viewport;
		controller.updateCandlesLive(candles(closes.slice(0, 16)));
		const rolledViewport = controller.getRenderState().viewport;
		expect(rolledViewport.rightIndex).toBe(initialViewport.rightIndex + 1);
		for (let i = 0; i < 5; i++) controller.updateCandlesLive(candles(closes.slice(0, 16)));
		expect(controller.getRenderState().rsi!.values[15]).toBeCloseTo(66.2496185536, 8);
		expect(controller.getRenderState().viewport).toEqual(rolledViewport);
		controller.updateCandlesLive(candles(closes.slice(0, 17)));
		expect(controller.getRenderState().rsi!.values[16]).toBeCloseTo(66.4809418347, 8);
	});
	it('recalculates when older history or a different Pair or Timeframe replaces the series', () => {
		const controller = chart(closes.slice(5));
		const truncatedValue = controller.getRenderState().rsi!.values.at(-1);
		controller.setCandles(candles());
		expect(controller.getRenderState().rsi!.values.at(-1)).not.toBe(truncatedValue);
		expect(controller.getRenderState().rsi!.values.at(-1)).toBeCloseTo(62.88071831, 7);
		controller.switchCandlesForTimeframe(candles(Array<number>(15).fill(10)), '1M');
		expect(controller.getRenderState().rsi!.values.at(-1)).toBe(50);
		controller.setCandles([]);
		expect(controller.getRenderState().rsi!.values).toEqual([]);
	});
	it('reserves one quarter of chart height and restores the original price pane', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		controller.setCandles(candles());
		const original = controller.getRenderState();
		expect(original.rsi).toBeNull();
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 14 }
		});
		const enabled = controller.getRenderState();
		expect(enabled.layout.rsiHeight).toBe(125);
		expect(enabled.layout.plotHeight).toBe(347);
		expect(enabled.viewport).toEqual(original.viewport);
		expect(enabled.priceScale).toEqual(original.priceScale);
		controller.resize(800, 600);
		expect(controller.getRenderState().layout.rsiHeight).toBe(150);
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: false, length: 14 }
		});
		expect(controller.getRenderState().layout.plotHeight).toBe(572);
	});
});

describe('configurable RSI length', () => {
	it('recalculates the seed and recurrence when length changes', () => {
		const controller = chart([10, 12, 11, 14, 12]);
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 2 }
		});
		const state = controller.getRenderState().rsi!;
		expect(state.length).toBe(2);
		expect(state.values.slice(0, 2)).toEqual([null, null]);
		expect(state.values[2]).toBeCloseTo(66.6666666667, 8);
		expect(state.values[3]).toBeCloseTo(88.8888888889, 8);
		expect(state.values[4]).toBeCloseTo(47.0588235294, 8);
	});
});

it.each([1, 500])(
	'requires N+1 Candles at length %i and retains length across series replacements',
	(length) => {
		const controller = chart(Array<number>(length).fill(10));
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length }
		});
		expect(controller.getRenderState().rsi!.values).toEqual(Array(length).fill(null));
		controller.updateCandlesLive(candles(Array<number>(length + 1).fill(10)));
		expect(controller.getRenderState().rsi!.values.at(-1)).toBe(50);
		controller.switchCandlesForTimeframe(candles([10]), '1M');
		expect(controller.getRenderState().rsi).toMatchObject({ length, values: [null] });
		controller.setCandles([]);
		expect(controller.getRenderState().rsi).toMatchObject({ length, values: [] });
	}
);

it('keeps the applied length and series when callers supply invalid lengths or toggle visibility', () => {
	const controller = chart([10, 12, 11]);
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 1 }
	});
	const applied = controller.getRenderState().rsi;
	for (const length of [0, -1, 501, 1.5, NaN, Infinity]) {
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length }
		});
		expect(controller.getRenderState().rsi).toEqual(applied);
	}
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: false, length: 1 }
	});
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 1 }
	});
	expect(controller.getRenderState().rsi).toMatchObject({ length: 1, values: [null, 100, 0] });
});

it('retains the applied chart settings when callers bypass appearance validation', () => {
	const controller = chart();
	const before = controller.getRenderState();
	for (const line of [
		{ color: 'red', transparency: 0 },
		{ color: '#12345z', transparency: 0 },
		{ color: '#ff0000', transparency: -1 },
		{ color: '#ff0000', transparency: 101 },
		{ color: '#ff0000', transparency: NaN },
		{ color: '#ff0000', transparency: Infinity }
	]) {
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 1, appearance: { ...DEFAULT_RSI_APPEARANCE, line } }
		});
		expect(controller.getRenderState().rsi).toEqual(before.rsi);
		expect(controller.getRenderState().viewport).toEqual(before.viewport);
	}
});

// Length 2: RSI 100, 50, 75, 60, 84.615... at slots 2–6.
// Independent wicks deliberately disagree with the higher closing-price low.
function divergenceCandles(): Candle[] {
	const data = candles([100, 102, 104, 102, 104, 103.5, 105.5, 106]);
	data[3].low = 90;
	data[4].low = 20; // The independent price low is at a different timestamp.
	data[5].low = 80;
	return data;
}

it('connects neighboring confirmed RSI lows to matching Candle lows inside the thresholds', () => {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.setCandles(divergenceCandles());
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 2 }
	});
	expect(controller.getRenderState().rsi!.divergences).toEqual([
		{
			direction: 'bullish',
			label: 'Bullish divergence',
			from: { index: 3, openTime: 1704326400, value: 50, kind: 'low', confirmedIndex: 4 },
			to: { index: 5, openTime: 1704499200, value: 60, kind: 'low', confirmedIndex: 6 }
		}
	]);
});

it('applies maximum RSI Pattern Span to endpoint slots and retains older qualifying history', () => {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	const history = [
		...divergenceCandles(),
		...candles(Array<number>(100).fill(106)).map((c, i) => ({
			...c,
			openTime: 1704758400 + i * 86400
		}))
	];
	controller.setCandles(history);
	const apply = (maxPatternSpan: number) =>
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 2, maxPatternSpan }
		});
	apply(2);
	expect(controller.getRenderState().rsi!.divergences).toHaveLength(1);
	controller.interact({ type: 'keydown', key: 'ArrowLeft' });
	controller.interact({
		type: 'wheel',
		x: 200,
		y: 100,
		deltaX: 0,
		deltaY: -120,
		deltaMode: 0,
		ctrlKey: false
	});
	controller.stepAnimation(100);
	expect(controller.getRenderState().rsi!.divergences).toHaveLength(1);
	apply(1);
	expect(controller.getRenderState().rsi!.divergences).toEqual([]);
	apply(60);
	expect(controller.getRenderState().rsi!.divergences).toHaveLength(1);
});

function patternChart(data: Candle[], options: Partial<AppliedIndicatorSettings['rsi']> = {}) {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.resize(900, 500);
	controller.setCandles(data);
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 2, ...options }
	});
	return controller;
}

it('mirrors bearish divergence using Candle highs at the RSI highs, regardless of closing-price highs', () => {
	const data = divergenceCandles().map((c) => ({
		...c,
		open: 300 - c.open,
		close: 300 - c.close,
		high: 300 - c.low,
		low: 300 - c.high
	}));
	const patterns = patternChart(data).getRenderState().rsi!.divergences;
	expect(patterns).toMatchObject([
		{
			direction: 'bearish',
			label: 'Bearish divergence',
			from: { index: 3, value: 50 },
			to: { index: 5 }
		}
	]);
	expect(patterns[0].to.value).toBeCloseTo(40, 8);
});

it('waits for closed-Candle confirmation and never duplicates repeated replacements or rollover', () => {
	const data = divergenceCandles();
	const controller = patternChart(data.slice(0, 7).map((c, i) => ({ ...c, isClosed: i < 6 })));
	expect(controller.getRenderState().rsi!.divergences).toEqual([]);
	for (const close of [100, 120, 110]) {
		controller.updateCandlesLive(
			data.slice(0, 7).map((c, i) => (i === 6 ? { ...c, close, isClosed: false } : c))
		);
		expect(controller.getRenderState().rsi!.divergences).toEqual([]);
	}
	controller.updateCandlesLive(data);
	const confirmed = controller.getRenderState().rsi!.divergences;
	expect(confirmed).toHaveLength(1);
	for (let i = 0; i < 5; i++) controller.updateCandlesLive(data);
	expect(controller.getRenderState().rsi!.divergences).toEqual(confirmed);
	controller.setCandles(data.slice(3)); // Different warmup after history replacement.
	expect(controller.getRenderState().rsi!.divergences).toEqual([]);
	controller.setCandles(data);
	expect(controller.getRenderState().rsi!.divergences).toEqual(confirmed);
	controller.switchCandlesForTimeframe(candles([100, 101, 102]), '1M');
	expect(controller.getRenderState().rsi!.divergences).toEqual([]);
});

it('anchors flat RSI lows and highs at the last equal Candle with following confirmation', () => {
	const data = candles([100, 102, 104, 102, 102, 104, 103.5, 103.5, 105.5, 106]);
	data[3].low = 20; // Must use the last flat Candle instead.
	data[4].low = 90;
	data[6].low = 95;
	data[7].low = 80;
	const patterns = patternChart(data).getRenderState().rsi!.divergences;
	expect(patterns).toMatchObject([
		{
			from: { index: 4, value: 50 },
			to: { index: 7, confirmedIndex: 8 }
		}
	]);
	expect(patterns[0].to.value).toBeCloseTo(62.5, 8);
	const mirrored = data.map((c) => ({
		...c,
		open: 300 - c.open,
		close: 300 - c.close,
		high: 300 - c.low,
		low: 300 - c.high
	}));
	const bearish = patternChart(mirrored).getRenderState().rsi!.divergences;
	expect(bearish).toMatchObject([{ direction: 'bearish', from: { index: 4 }, to: { index: 7 } }]);
	expect(bearish[0].to.value).toBeCloseTo(37.5, 8);
	expect(patternChart(data.slice(0, 8)).getRenderState().rsi!.divergences).toEqual([]);
});

it('uses strength 2 on both sides and waits for two closed confirmation Candles', () => {
	const data = candles([100, 102, 104, 103, 101, 103, 105, 104.5, 104, 106, 108, 109]);
	data[4].low = 90;
	data[8].low = 80;
	const pending = data.slice(0, 11).map((c, i) => ({ ...c, isClosed: i < 10 }));
	expect(patternChart(pending).getRenderState().rsi!.divergences).toHaveLength(1);
	const controller = patternChart(pending, { swingStrength: 2 });
	expect(controller.getRenderState().rsi!.divergences).toEqual([]);
	controller.updateCandlesLive(data);
	expect(controller.getRenderState().rsi!.divergences).toMatchObject([
		{ from: { index: 4, confirmedIndex: 6 }, to: { index: 8, confirmedIndex: 10 } }
	]);
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 2, swingStrength: 3 }
	});
	expect(controller.getRenderState().rsi!.divergences).toEqual([]);
});

it.each(['price', 'RSI'] as const)(
	'excludes equal %s from strict divergence comparisons',
	(equal) => {
		const data = divergenceCandles();
		if (equal === 'price') data[5].low = data[3].low;
		else data[5].close = 103; // Both lows have RSI 50 at length 2.
		expect(patternChart(data).getRenderState().rsi!.divergences).toEqual([]);
		const mirrored = data.map((c) => ({
			...c,
			open: 300 - c.open,
			close: 300 - c.close,
			high: 300 - c.low,
			low: 300 - c.high
		}));
		expect(patternChart(mirrored).getRenderState().rsi!.divergences).toEqual([]);
	}
);

it('never skips an intervening same-kind RSI turn to find an older price match', () => {
	// RSI lows at 3 = 50, 5 = 60, 7 = 300/7. The last is above the first,
	// but below the immediately preceding low, so only 3→5 qualifies.
	const data = candles([100, 102, 104, 102, 104, 103.5, 104.5, 103.5, 105, 106]);
	data[3].low = 90;
	data[5].low = 80;
	data[7].low = 70;
	expect(patternChart(data).getRenderState().rsi!.divergences).toMatchObject([
		{ from: { index: 3 }, to: { index: 5 } }
	]);
	data[5].low = 95; // The newest low cannot skip 5 to compare with 3.
	expect(patternChart(data).getRenderState().rsi!.divergences).toEqual([]);
});

it('retains calculation eligibility through visibility, layout and appearance edits', () => {
	const controller = patternChart(divergenceCandles());
	const before = controller.getRenderState().rsi!.divergences;
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 2, divergenceEnabled: false }
	});
	expect(controller.getRenderState().rsi).toMatchObject({
		divergenceEnabled: false,
		divergences: before
	});
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: {
			enabled: true,
			length: 2,
			thresholds: { lower: 5, upper: 10 },
			appearance: { ...DEFAULT_RSI_APPEARANCE, divergence: { color: '#ff00ff', transparency: 75 } }
		}
	});
	expect(controller.getRenderState().rsi!.divergences).toEqual(before);
	controller.setRsiHeightFraction(0.5);
	controller.interact({ type: 'keydown', key: 'ArrowLeft' });
	controller.interact({
		type: 'wheel',
		x: 200,
		y: 100,
		deltaX: 0,
		deltaY: -120,
		deltaMode: 0,
		ctrlKey: false
	});
	controller.stepAnimation(100);
	expect(controller.getRenderState().rsi!.divergences).toEqual(before);
	for (const invalid of [0, -1, 1.5, NaN, Infinity, 11]) {
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 2, swingStrength: invalid }
		});
		expect(controller.getRenderState().rsi!.divergences).toEqual(before);
	}
});

it('detects divergence outside the thresholds and preserves completed history after later unfavorable price movement', () => {
	const data = candles([100, 102, 104, 84, 86, 85.5, 87.5, 50, 40]);
	data[3].low = 75;
	data[5].low = 70;
	const controller = patternChart(data);
	expect(controller.getRenderState().rsi!.divergences).toMatchObject([
		{
			direction: 'bullish',
			from: { index: 3 },
			to: { index: 5 }
		}
	]);
	expect(controller.getRenderState().rsi!.divergences[0].from.value).toBeCloseTo(100 / 11, 8);
	expect(controller.getRenderState().rsi!.divergences[0].to.value).toBeCloseTo((100 * 3) / 14, 8);
	controller.updateCandlesLive([
		...data,
		{
			...data.at(-1)!,
			openTime: data.at(-1)!.openTime + 86400,
			close: 20,
			low: 10,
			isClosed: false
		}
	]);
	expect(controller.getRenderState().rsi!.divergences).toHaveLength(1);
});

it('does not fabricate a turning point from RSI warmup or an unfinished flat run', () => {
	const data = candles([100, 102, 100, 102, 101.5, 103.5, 104]);
	data[2].low = 90;
	data[4].low = 80;
	// Slot 2 has RSI 50 but no available RSI to its left; slot 4 cannot pair with it.
	expect(patternChart(data).getRenderState().rsi!.divergences).toEqual([]);
	for (const prices of [[], [100], [100, 100], Array<number>(20).fill(100)])
		expect(patternChart(candles(prices)).getRenderState().rsi!.divergences).toEqual([]);
});

it('applies ordered RSI thresholds without changing readings and rejects invalid replacements', () => {
	const controller = chart();
	const before = controller.getRenderState();
	expect(before.rsi).toMatchObject({ thresholds: { lower: 30, upper: 70 } });
	const settings = {
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 14, thresholds: { lower: 20.5, upper: 80 } }
	};
	controller.applyIndicatorSettings(settings);
	expect(controller.getRenderState().rsi).toMatchObject({ thresholds: { lower: 20.5, upper: 80 } });
	for (const thresholds of [
		{ lower: 80, upper: 80 },
		{ lower: 90, upper: 20 },
		{ lower: -1, upper: 70 },
		{ lower: 30, upper: 101 },
		{ lower: NaN, upper: 70 },
		{ lower: 30, upper: Infinity }
	]) {
		controller.applyIndicatorSettings({ ...settings, rsi: { ...settings.rsi, thresholds } });
		expect(controller.getRenderState().rsi!.thresholds).toEqual({ lower: 20.5, upper: 80 });
	}
	expect(controller.getRenderState().rsi!.values).toEqual(before.rsi!.values);
	expect(controller.getRenderState().viewport).toEqual(before.viewport);
});

// Hand-worked Wilder length-2 worksheet: seeded gain/loss = 1/1 (RSI 50).
// Changes -2, +0.5, -0.265151..., +0.75 give RSI 25 → 40 → 33 → 66.3316... .
// These are real OHLC Candles; no RSI values are injected into the controller.
function failureCandles(): Candle[] {
	return candles([100, 102, 100, 98, 98.5, 98.5 - 35 / 132, 98.5 - 35 / 132 + 0.75, 99]);
}

it('shows the closed bullish 25 → 40 → 33 → above-40 failure swing independently of price and divergence', () => {
	const controller = patternChart(failureCandles(), { divergenceEnabled: false });
	const rsi = controller.getRenderState().rsi!;
	expect(rsi.values[3]).toBe(25);
	expect(rsi.values[4]).toBeCloseTo(40, 10);
	expect(rsi.values[5]).toBeCloseTo(33, 10);
	expect(rsi.failureSwings).toMatchObject([
		{
			direction: 'bullish',
			label: 'Bullish failure swing',
			from: { index: 3, value: 25 },
			rebound: { index: 4 },
			pullback: { index: 5 },
			breakout: { index: 6, openTime: 1704585600 }
		}
	]);
	expect(rsi.failureSwings[0].rebound.value).toBeCloseTo(40, 10);
	expect(rsi.failureSwings[0].pullback.value).toBeCloseTo(33, 10);
	expect(rsi.failureSwings[0].breakout.value).toBeCloseTo(13200 / 199, 10);
	expect(rsi.divergences).toEqual([]);
});

// Strength 2: RSI slots 2–10 = 50, 40, 25, 33⅓, 40, 36.36..., 33⅓, 71.4286..., 81.818... .
// Turns at slots 4/6/8 each have two neighbors; breakout 9 precedes confirmation 10.
const delayedFailureCloses = [
	100, 102, 100, 99.5, 98.75, 98.875, 98.9375, 98.90625, 98.890625, 99.015625, 99.078125, 99.07
];

it('waits for closed-Candle confirmation after an early breakout while preserving its actual anchors', () => {
	const data = candles(delayedFailureCloses);
	const controller = patternChart(data.slice(0, 10), { swingStrength: 2, maxPatternSpan: 5 });
	expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
	controller.updateCandlesLive(data.slice(0, 11));
	// Slot 10 is closed in the source data, and confirms the low at 8.
	expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
		{
			from: { index: 4 },
			rebound: { index: 6 },
			pullback: { index: 8, confirmedIndex: 10 },
			breakout: { index: 9 }
		}
	]);
	controller.updateCandlesLive(data);
	expect(controller.getRenderState().rsi!.failureSwings).toHaveLength(1);
	const invalid = data.map((c) => ({ ...c }));
	invalid[10] = { ...invalid[10], open: 98, close: 98, high: 99, low: 97 };
	controller.setCandles(invalid);
	expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
});

it('cancels lost consecutive structure rather than skipping intervening turns to a later breakout', () => {
	// RSI 25, 50, 40, 43.75, 41.469..., 76.829...: the extra high/low loses the attempt.
	const data = candles([100, 102, 100, 98, 99, 98.625, 98.6875, 98.66, 99.0625, 99]);
	expect(patternChart(data).getRenderState().rsi!.failureSwings).toEqual([]);
});

function mirrorCandles(data: Candle[]): Candle[] {
	return data.map((c) => ({
		...c,
		open: 300 - c.open,
		close: 300 - c.close,
		high: 300 - c.low,
		low: 300 - c.high
	}));
}

it('cancels a failure swing when a pullback crosses the threshold between strength-3 turning points', () => {
	// Independently established length-2 RSI slots 2–16:
	// 50, 35, 36, 37, 25, 35, 40, 29, 35, 36, 37, 33, 35, 41, 42.
	// Slot 9 crosses 30 but cannot be a strength-3 low because slot 6 is lower.
	const data = candles([
		100, 102, 100, 99.14285714285714, 99.16517857142857, 99.17669359410431, 98.99982284580499,
		99.04177295918367, 99.05488236961452, 99.02256089217296, 99.02798547579951, 99.02848696725457,
		99.02874567316393, 99.02774220781855, 99.02788500865616, 99.02812825415073, 99.02815097104319
	]).map((c) => ({ ...c, isClosed: true }));
	for (const fixture of [data, mirrorCandles(data)]) {
		const controller = patternChart(fixture, { swingStrength: 3 });
		expect(controller.getRenderState().rsi!.values[9]).toBeCloseTo(fixture === data ? 29 : 71, 8);
		expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
	}
});

// Dyadic closes keep the slot-9 touch exactly at RSI 50 (smoothed gain = loss = 21/512).
// Strength-3 anchors: 6 (500/17), 8 (700/11), 13 (1650/31), breakout 15 (3650/51).
const thresholdTouchCloses = [
	100, 102, 100, 99.5, 99.5625, 99.59375, 99.40625, 99.53125, 99.59375, 99.55859375, 99.56640625,
	99.5703125, 99.572265625, 99.5703125, 99.5712890625, 99.5732421875, 99.57421875
];

it.each([49, 50, 51])(
	'holds or cancels an unconfirmed strength-3 pullback at threshold %s in both directions',
	(boundary) => {
		const data = candles(thresholdTouchCloses).map((c) => ({ ...c, isClosed: true }));
		for (const bearish of [false, true]) {
			const controller = patternChart(bearish ? mirrorCandles(data) : data, {
				swingStrength: 3,
				thresholds: bearish ? { lower: 0, upper: 100 - boundary } : { lower: boundary, upper: 100 }
			});
			expect(controller.getRenderState().rsi!.values[9]).toBe(50);
			if (boundary === 49) {
				expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
					{
						direction: bearish ? 'bearish' : 'bullish',
						from: { index: 6 },
						rebound: { index: 8 },
						pullback: { index: 13, confirmedIndex: 16 },
						breakout: { index: 15 }
					}
				]);
			} else {
				expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
			}
		}
	}
);

it('allows a fresh excursion after a strength-3 threshold touch cancels the previous attempt', () => {
	// Fresh low 20 (< 1), rebound 23 (~85.71), pullback 26 (~70.59), breakout 27 (~89.80).
	const data = candles([
		...thresholdTouchCloses,
		97.57421875,
		96.57421875,
		96.07421875,
		95.82421875,
		96.82421875,
		97.32421875,
		97.57421875,
		97.54296875,
		97.52734375,
		97.51953125,
		97.64453125,
		97.70703125,
		97.73828125
	]).map((c) => ({ ...c, isClosed: true }));
	for (const bearish of [false, true]) {
		const fixture = bearish ? mirrorCandles(data) : data;
		const controller = patternChart(fixture.slice(0, 17), {
			swingStrength: 3,
			thresholds: bearish ? { lower: 0, upper: 50 } : { lower: 50, upper: 100 }
		});
		expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
		for (let update = 0; update < 3; update++) controller.updateCandlesLive(fixture);
		expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
			{
				direction: bearish ? 'bearish' : 'bullish',
				from: { index: 20 },
				rebound: { index: 23 },
				pullback: { index: 26, confirmedIndex: 29 },
				breakout: { index: 27 }
			}
		]);
	}
});

it('mirrors the complete bearish sequence, excludes a Forming breakout, and follows custom thresholds', () => {
	for (const bearish of [false, true]) {
		const data = bearish ? mirrorCandles(failureCandles()) : failureCandles();
		const controller = patternChart(data, { divergenceEnabled: false });
		expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
			{
				direction: bearish ? 'bearish' : 'bullish',
				label: bearish ? 'Bearish failure swing' : 'Bullish failure swing',
				from: { index: 3 },
				rebound: { index: 4 },
				pullback: { index: 5 },
				breakout: { index: 6 }
			}
		]);
		const forming = data.slice(0, 7).map((c, i) => ({ ...c, isClosed: i < 6 }));
		controller.setCandles(forming);
		expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
		controller.updateCandlesLive(data);
		expect(controller.getRenderState().rsi!.failureSwings).toHaveLength(1);
		const apply = (lower: number, upper: number) =>
			controller.applyIndicatorSettings({
				...DEFAULT_APPLIED_INDICATOR_SETTINGS,
				rsi: { enabled: true, length: 2, thresholds: { lower, upper } }
			});
		apply(20, 80); // The initial 25/75 no longer qualifies.
		expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
		apply(28, 72);
		expect(controller.getRenderState().rsi!.failureSwings).toHaveLength(1);
	}
});

it('requires strict excursion, pullback hold and breakout, including exact threshold touches in both directions', () => {
	// Dyadic closes give exact RSI 25 → 75 → 50 → 75 → above 75.
	const data = candles([100, 102, 100, 98, 102, 100.5, 102.75, 104.75, 105]);
	for (const bearish of [false, true]) {
		const fixture = bearish ? mirrorCandles(data) : data;
		const controller = patternChart(fixture.slice(0, 7));
		expect(controller.getRenderState().rsi!.values.slice(3, 7)).toEqual(
			bearish ? [75, 25, 50, 25] : [25, 75, 50, 75]
		);
		expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
		controller.setCandles(fixture);
		expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
			{ breakout: { index: 7 } }
		]);
		for (const boundary of [25, 50, 75]) {
			const thresholds = bearish
				? { lower: 0, upper: 100 - boundary }
				: { lower: boundary, upper: 100 };
			controller.applyIndicatorSettings({
				...DEFAULT_APPLIED_INDICATOR_SETTINGS,
				rsi: { enabled: true, length: 2, thresholds }
			});
			expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
		}
	}
});

it('bounds initial-to-breakout Candle slots, excludes confirmation delay, and searches all loaded history', () => {
	const prices = [...delayedFailureCloses, ...Array<number>(100).fill(99.07)];
	// A time gap does not add Candle slots to the pattern span.
	const history = candles(prices).map((c, i) => ({
		...c,
		openTime: c.openTime + (i >= 6 ? 10 * 86400 : 0)
	}));
	const controller = patternChart(history, { swingStrength: 2, maxPatternSpan: 5 });
	const patterns = controller.getRenderState().rsi!.failureSwings;
	expect(patterns).toMatchObject([{ from: { index: 4 }, breakout: { index: 9 } }]);
	const apply = (maxPatternSpan: number) =>
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 2, swingStrength: 2, maxPatternSpan }
		});
	apply(4);
	expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
	apply(5);
	controller.interact({ type: 'keydown', key: 'ArrowLeft' });
	controller.interact({
		type: 'wheel',
		x: 200,
		y: 100,
		deltaX: 0,
		deltaY: -120,
		deltaMode: 0,
		ctrlKey: false
	});
	controller.stepAnimation(100);
	expect(controller.getRenderState().rsi!.failureSwings).toEqual(patterns);
	controller.switchCandlesForTimeframe([], '1M');
	expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
	controller.setCandles(history);
	expect(controller.getRenderState().rsi!.failureSwings).toEqual(patterns);
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 14, swingStrength: 2, maxPatternSpan: 5 }
	});
	expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
});

it('completes once per excursion despite repeated crossings and live updates, and re-arms only after a fresh excursion', () => {
	// First breakout 7, repeated crossing 9; fresh oversold low 11, second breakout 14.
	const data = candles([
		100, 102, 100, 98, 99, 98.625, 98.8125, 99.0625, 98.8, 99.1, 97, 96, 97, 96.8, 98, 98
	]);
	for (const fixture of [data, mirrorCandles(data)]) {
		const controller = patternChart(fixture.slice(0, 10));
		expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
			{ breakout: { index: 7 } }
		]);
		for (let update = 0; update < 5; update++) controller.updateCandlesLive(fixture);
		expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
			{ from: { index: 3 }, breakout: { index: 7 } },
			{ from: { index: 11 }, breakout: { index: 14 } }
		]);
		const patterns = controller.getRenderState().rsi!.failureSwings;
		controller.setCandles(fixture.map((c) => ({ ...c, low: c.low - 50, high: c.high + 50 })));
		expect(controller.getRenderState().rsi!.failureSwings).toEqual(patterns);
		controller.setCandles(fixture);
		expect(controller.getRenderState().rsi!.failureSwings).toEqual(patterns);
	}
});

it('retains independently hidden failure swings through appearance, navigation, RSI toggles and restoration', () => {
	const controller = patternChart(failureCandles());
	const qualified = controller.getRenderState().rsi!.failureSwings;
	expect(controller.getRenderState().rsi!.failureSwingsEnabled).toBe(true);
	const rsi = {
		enabled: true,
		length: 2,
		divergenceEnabled: false,
		failureSwingsEnabled: false,
		appearance: { ...DEFAULT_RSI_APPEARANCE, failureSwing: { color: '#ff00aa', transparency: 75 } }
	};
	controller.applyIndicatorSettings({ ...DEFAULT_APPLIED_INDICATOR_SETTINGS, rsi });
	expect(controller.getRenderState().rsi).toMatchObject({
		failureSwingsEnabled: false,
		failureSwings: qualified
	});
	controller.interact({ type: 'keydown', key: 'ArrowLeft' });
	controller.interact({
		type: 'wheel',
		x: 200,
		y: 100,
		deltaX: 0,
		deltaY: -120,
		deltaMode: 0,
		ctrlKey: false
	});
	controller.stepAnimation(100);
	controller.setRsiHeightFraction(0.4);
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { ...rsi, enabled: false }
	});
	expect(controller.getRenderState().rsi).toBeNull();
	controller.applyIndicatorSettings({ ...DEFAULT_APPLIED_INDICATOR_SETTINGS, rsi });
	expect(controller.getRenderState().rsi).toMatchObject({
		failureSwingsEnabled: false,
		failureSwings: qualified
	});
});

it('cancels a broken pullback before a replacement turning point has enough closed-Candle confirmation', () => {
	// Low 8 (33⅓) confirms at 10. Slots 9/10 stay below rebound 40, then slot 11
	// falls below low 8 before breakout 12. Neither replacement turn is confirmed yet.
	const prices = [
		...delayedFailureCloses.slice(0, 9),
		98.89453125,
		98.896484375,
		98.89208984375,
		99.01708984375,
		99.02
	];
	const controller = patternChart(candles(prices), { swingStrength: 2 });
	expect(controller.getRenderState().rsi!.values[10]).toBeLessThan(40);
	expect(controller.getRenderState().rsi!.values[11]).toBeLessThan(
		controller.getRenderState().rsi!.values[8]!
	);
	expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
});

it('uses the last closed Candle of flat rebound/pullback turns without duplicate structures', () => {
	// RSI 25 → 50 → 50 → 40 → 40 → 60.8695..., so flat anchors are 5 and 7.
	const data = candles([100, 102, 100, 98, 99, 99, 98.8125, 98.8125, 98.9375, 99]);
	for (const fixture of [data, mirrorCandles(data)]) {
		const controller = patternChart(fixture);
		expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
			{
				from: { index: 3 },
				rebound: { index: 5 },
				pullback: { index: 7 },
				breakout: { index: 8 }
			}
		]);
		controller.setCandles(fixture.slice(0, 8).map((c, i) => ({ ...c, isClosed: i < 7 })));
		expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
	}
});

it('requires closed Candle history throughout a failure swing, not just around its confirmed turns', () => {
	const data = candles([
		100, 102, 100, 99.5, 98.75, 98.875, 98.9, 98.95, 99, 98.999, 98.998, 98.997, 98.996, 99.5, 99.6
	]);
	const controller = patternChart(data);
	expect(controller.getRenderState().rsi!.failureSwings).toMatchObject([
		{
			from: { index: 4 },
			rebound: { index: 8 },
			pullback: { index: 12 },
			breakout: { index: 13 }
		}
	]);
	data[6].isClosed = false; // Outside each strength-1 turn's local confirmation neighborhood.
	controller.setCandles(data);
	expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
});

it('restarts RSI warm-up across undefined-calculation gaps while staying continuous across market closures', () => {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.resize(900, 500);
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: { enabled: true, length: 2 }
	});

	// Fri, Mon (weekend omitted), Tue -> continuous 3-candle segment (RSI ready at index 2 = 100)
	// Wed -> undefined gap (resets RSI)
	// Thu, Fri, Mon (weekend omitted) -> fresh warm-up (indices 4 & 5 null, index 6 = 0)
	const series: Candle[] = [
		{ openTime: 1704412800, open: 10, high: 11, low: 9, close: 10, volume: 0, isClosed: true },
		{ openTime: 1704672000, open: 12, high: 13, low: 11, close: 12, volume: 0, isClosed: true },
		{ openTime: 1704758400, open: 14, high: 15, low: 13, close: 14, volume: 0, isClosed: true },
		{
			openTime: 1704844800,
			open: Number.NaN,
			high: Number.NaN,
			low: Number.NaN,
			close: Number.NaN,
			volume: 0,
			isClosed: true,
			gapReason: 'Denominator range includes zero'
		},
		{ openTime: 1704931200, open: 30, high: 31, low: 29, close: 30, volume: 0, isClosed: true },
		{ openTime: 1705017600, open: 28, high: 29, low: 27, close: 28, volume: 0, isClosed: true },
		{ openTime: 1705276800, open: 26, high: 27, low: 25, close: 26, volume: 0, isClosed: false }
	];

	controller.setCandles(series);
	const values = controller.getRenderState().rsi!.values;
	expect(values[0]).toBeNull();
	expect(values[1]).toBeNull();
	expect(values[2]).toBe(100);
	expect(values[3]).toBeNull();
	expect(values[4]).toBeNull();
	expect(values[5]).toBeNull();
	expect(values[6]).toBe(0);
});

it('detects RSI Divergence using theoretical wicks on either side of a gap and never spans across a gap', () => {
	// Segment with a bullish divergence: two confirmed RSI lows (indices 3 and 7)
	// where index 7 has a lower theoretical wick low (85 < 90) and higher RSI than index 3
	const makeSegment = (baseTime: number): Candle[] => {
		const prices = [100, 102, 98, 94, 97, 100, 98, 96.5, 99, 101];
		const seg = prices.map((close, i) => ({
			openTime: baseTime + i * 86400,
			open: close,
			high: close + 1,
			low: close - 1,
			close,
			volume: 0,
			isClosed: true
		}));
		// Set theoretical low wick at second turning point lower than first
		seg[3].low = 90;
		seg[7].low = 85;
		return seg;
	};

	const seg1 = makeSegment(1704067200);
	const gapIndex = seg1.length;
	const gap: Candle = {
		openTime: 1704067200 + gapIndex * 86400,
		open: Number.NaN,
		high: Number.NaN,
		low: Number.NaN,
		close: Number.NaN,
		volume: 0,
		isClosed: true,
		gapReason: 'Denominator range includes zero'
	};
	const seg2 = makeSegment(1704067200 + (gapIndex + 1) * 86400);
	// Make seg2's first turning point low even lower than seg1's last low so a naive cross-gap scan would pair them
	seg2[3].low = 70;
	seg2[7].low = 65;

	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.resize(900, 500);
	controller.setCandles([...seg1, gap, ...seg2]);
	controller.applyIndicatorSettings({
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: {
			enabled: true,
			length: 2,
			swingStrength: 1,
			maxPatternSpan: 30,
			divergenceEnabled: true
		}
	});

	const divergences = controller.getRenderState().rsi!.divergences;
	// Should detect one bullish divergence inside seg1 and one inside seg2, and never span across gapIndex
	expect(divergences).toHaveLength(2);
	expect(divergences[0]).toMatchObject({
		direction: 'bullish',
		from: { index: 3 },
		to: { index: 7 }
	});
	expect(divergences[1]).toMatchObject({
		direction: 'bullish',
		from: { index: gapIndex + 1 + 3 },
		to: { index: gapIndex + 1 + 7 }
	});
});
