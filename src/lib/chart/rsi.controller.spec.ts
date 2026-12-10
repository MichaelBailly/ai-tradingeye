import { DEFAULT_RSI_APPEARANCE } from '#lib/indicators/appearance.ts';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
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
	const controller = new ChartController();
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
		controller.panBySlots(-10);
		controller.zoomAt(3, 250);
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
		const controller = new ChartController();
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
	const controller = new ChartController();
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
	const controller = new ChartController();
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
	controller.panBySlots(-60);
	controller.zoomAt(2, 200);
	expect(controller.getRenderState().rsi!.divergences).toHaveLength(1);
	apply(1);
	expect(controller.getRenderState().rsi!.divergences).toEqual([]);
	apply(60);
	expect(controller.getRenderState().rsi!.divergences).toHaveLength(1);
});

function patternChart(
	data: Candle[],
	options: { swingStrength?: number; maxPatternSpan?: number; divergenceEnabled?: boolean } = {}
) {
	const controller = new ChartController();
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
	controller.panBySlots(-1);
	controller.zoomAt(2, 200);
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
