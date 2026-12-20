import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { DEFAULT_RSI_APPEARANCE } from '#lib/indicators/appearance.ts';
import type { AppliedIndicatorSettings } from '#lib/indicators/appliedSettings.ts';
import { expect, it } from 'vitest';
import { ChartController } from './controller';

it('applies both Indicators together and retains hidden parameters across series changes', () => {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.resize(900, 500);
	controller.setCandles(
		Array.from({ length: 5 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: 10,
			high: 11,
			low: 9,
			close: 10,
			volume: 100,
			isClosed: true
		}))
	);
	controller.applyIndicatorSettings({
		rsi: { enabled: true, length: 2 },
		bollinger: { enabled: true, length: 3, multiplier: 1.5 }
	});
	const applied = controller.getRenderState();
	expect(applied.rsi).toMatchObject({ length: 2, values: [null, null, 50, 50, 50] });
	expect(applied.bollinger).toMatchObject({ length: 3, multiplier: 1.5 });
	expect(applied.bollinger!.values[2]).toEqual({ upper: 10, middle: 10, lower: 10 });
	controller.applyIndicatorSettings({
		rsi: { enabled: false, length: 1 },
		bollinger: { enabled: true, length: 2, multiplier: 3 }
	});
	expect(controller.getRenderState().rsi).toBeNull();
	expect(controller.getRenderState().bollinger).toMatchObject({ length: 2, multiplier: 3 });
	controller.switchCandlesForTimeframe([...applied.candles], '1M');
	controller.applyIndicatorSettings({
		rsi: { enabled: true, length: 1 },
		bollinger: { enabled: false, length: 2, multiplier: 3 }
	});
	expect(controller.getRenderState().rsi).toMatchObject({
		length: 1,
		values: [null, 50, 50, 50, 50]
	});
	expect(controller.getRenderState().bollinger).toBeNull();
	expect(controller.getRenderState().layout.rsiHeight).toBe(applied.layout.rsiHeight);
});

it('changes RSI Thresholds without replacing RSI, Bollinger Bands or Regular RSI Divergence results', () => {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.setCandles(
		[100, 102, 104, 102, 104, 103.5, 105.5, 106].map((close, i) => ({
			openTime: 1704067200 + i * 86400,
			open: close,
			high: close + 1,
			low: i === 3 ? 90 : i === 5 ? 80 : close - 1,
			close,
			volume: 100,
			isClosed: i < 7
		}))
	);
	const settings = {
		rsi: { enabled: true, length: 2 },
		bollinger: { enabled: true, length: 3, multiplier: 2 }
	};
	controller.applyIndicatorSettings(settings);
	const before = controller.getRenderState();
	expect(before.rsi!.divergences).toHaveLength(1);
	controller.applyIndicatorSettings({
		...settings,
		rsi: { ...settings.rsi, thresholds: { lower: 20, upper: 80 } }
	});
	const after = controller.getRenderState();
	expect(after.rsi!.values).toBe(before.rsi!.values);
	expect(after.bollinger!.values).toBe(before.bollinger!.values);
	expect(after.rsi!.divergences).toBe(before.rsi!.divergences);
	expect(after.rsi!.failureSwings).not.toBe(before.rsi!.failureSwings);
});

function studyChart() {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
	controller.resize(900, 500);
	controller.setCandles(
		[100, 102, 104, 102, 104, 103.5, 105.5, 106].map((close, i) => ({
			openTime: 1704067200 + i * 86400,
			open: close,
			high: close + 1,
			low: i === 3 ? 90 : i === 5 ? 80 : close - 1,
			close,
			volume: 100,
			isClosed: i < 7
		}))
	);
	const settings: AppliedIndicatorSettings = {
		rsi: { enabled: true, length: 2 },
		bollinger: { enabled: true, length: 3, multiplier: 2 }
	};
	controller.applyIndicatorSettings(settings);
	return { controller, settings };
}

it('retains calculation results across unchanged, appearance and visibility settings', () => {
	const { controller, settings } = studyChart();
	const before = controller.getRenderState();
	controller.consumeDirty();
	controller.applyIndicatorSettings(structuredClone(settings));
	expect(controller.consumeDirty()).toBe(false);
	const styled = {
		...settings,
		rsi: {
			...settings.rsi,
			divergenceEnabled: false,
			failureSwingsEnabled: false,
			appearance: { ...DEFAULT_RSI_APPEARANCE, line: { color: '#ff00ff', transparency: 20 } }
		}
	};
	controller.applyIndicatorSettings(styled);
	controller.applyIndicatorSettings({
		...styled,
		rsi: { ...styled.rsi, enabled: false },
		bollinger: { ...styled.bollinger, enabled: false }
	});
	expect(controller.getRenderState().rsi).toBeNull();
	expect(controller.getRenderState().bollinger).toBeNull();
	controller.applyIndicatorSettings(styled);
	const after = controller.getRenderState();
	expect(after.rsi!.values).toBe(before.rsi!.values);
	expect(after.rsi!.divergences).toBe(before.rsi!.divergences);
	expect(after.rsi!.failureSwings).toBe(before.rsi!.failureSwings);
	expect(after.bollinger!.values).toBe(before.bollinger!.values);
	expect(after.rsi).toMatchObject({
		divergenceEnabled: false,
		failureSwingsEnabled: false,
		appearance: { line: { color: '#ff00ff', transparency: 20 } }
	});
});

it('rejects invalid Indicator settings atomically across both Indicators', () => {
	const { controller, settings } = studyChart();
	const before = controller.getRenderState();
	for (const invalid of [
		{
			rsi: { ...settings.rsi, length: 0 },
			bollinger: { enabled: false, length: 2, multiplier: 3 }
		},
		{
			rsi: { ...settings.rsi, enabled: false, length: 1 },
			bollinger: { ...settings.bollinger, multiplier: NaN }
		}
	]) {
		controller.consumeDirty();
		controller.applyIndicatorSettings(invalid);
		expect(controller.consumeDirty()).toBe(false);
		const after = controller.getRenderState();
		expect(after.rsi).toEqual(before.rsi);
		expect(after.bollinger).toEqual(before.bollinger);
		expect(after.rsi!.values).toBe(before.rsi!.values);
		expect(after.bollinger!.values).toBe(before.bollinger!.values);
	}
});

it('invalidates patterns independently of series and retains confirmed turns across RSI Pattern Span changes', () => {
	const { controller, settings } = studyChart();
	const before = controller.getRenderState();
	controller.applyIndicatorSettings({ ...settings, rsi: { ...settings.rsi, maxPatternSpan: 3 } });
	const span = controller.getRenderState();
	expect(span.rsi!.values).toBe(before.rsi!.values);
	expect(span.rsi!.divergences).not.toBe(before.rsi!.divergences);
	expect(span.rsi!.divergences[0].from).toBe(before.rsi!.divergences[0].from);
	expect(span.rsi!.failureSwings).not.toBe(before.rsi!.failureSwings);
	controller.applyIndicatorSettings({ ...settings, rsi: { ...settings.rsi, swingStrength: 2 } });
	const strength = controller.getRenderState();
	expect(strength.rsi!.values).toBe(before.rsi!.values);
	expect(strength.rsi!.divergences).toEqual([]);
	controller.applyIndicatorSettings({ ...settings, rsi: { ...settings.rsi, length: 1 } });
	const length = controller.getRenderState();
	expect(length.rsi!.values).not.toBe(before.rsi!.values);
	expect(length.rsi!.values).toEqual([null, 100, 100, 0, 100, 0, 100, 100]);
	expect(length.bollinger!.values).toBe(before.bollinger!.values);
	controller.applyIndicatorSettings({
		...settings,
		rsi: { ...settings.rsi, length: 1 },
		bollinger: { ...settings.bollinger, multiplier: 3 }
	});
	const bands = controller.getRenderState();
	expect(bands.rsi!.values).toBe(length.rsi!.values);
	expect(bands.rsi!.divergences).toBe(length.rsi!.divergences);
	expect(bands.rsi!.failureSwings).toBe(length.rsi!.failureSwings);
	expect(bands.bollinger!.values).not.toBe(length.bollinger!.values);
});
