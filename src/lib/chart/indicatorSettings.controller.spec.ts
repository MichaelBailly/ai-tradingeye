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
