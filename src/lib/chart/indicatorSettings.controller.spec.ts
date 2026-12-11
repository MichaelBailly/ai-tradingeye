import { expect, it } from 'vitest';
import { ChartController } from './controller';

it('applies both Indicators together and retains hidden parameters across series changes', () => {
	const controller = new ChartController();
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
	const controller = new ChartController();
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
