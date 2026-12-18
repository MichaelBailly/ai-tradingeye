import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import {
	CHART_APPEARANCE_STORAGE_KEY,
	createChartAppearanceSettings,
	DEFAULT_CANDLES_APPEARANCE,
	DEFAULT_CHART_APPEARANCE,
	deriveChartTheme,
	getEffectiveBottomBackgroundColor,
	getEffectiveTopBackgroundColor,
	getLastPriceBadgeInk,
	getRelativeLuminance
} from './appearance';
import type { StorageLike } from './preferences';

function memoryStorage(initial: string | null = null): StorageLike {
	const records = new Map<string, string>();
	if (initial !== null) records.set(CHART_APPEARANCE_STORAGE_KEY, initial);
	return {
		getItem: (key) => records.get(key) ?? null,
		setItem: (key, value) => {
			records.set(key, value);
		}
	};
}

describe('Chart Appearance settings', () => {
	it('starts with default solid #131722 background before restoring remembered preferences', () => {
		const stored = JSON.stringify({
			background: {
				mode: 'gradient',
				solidColor: '#112233',
				gradientTopColor: '#223344',
				gradientBottomColor: '#334455'
			}
		});
		const storage = memoryStorage(stored);
		const settings = createChartAppearanceSettings(storage);

		expect(get(settings)).toEqual(DEFAULT_CHART_APPEARANCE);
		expect(get(settings).background.mode).toBe('solid');
		expect(get(settings).background.solidColor).toBe('#131722');
		expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(stored);
	});

	it('restores preferences once without rewriting storage and lowercases hex colors', () => {
		const stored = JSON.stringify({
			background: {
				mode: 'gradient',
				solidColor: '#AABBCC',
				gradientTopColor: '#112233',
				gradientBottomColor: '#DDEEFF'
			}
		});
		const storage = memoryStorage(stored);
		const settings = createChartAppearanceSettings(storage);

		settings.restore();
		expect(get(settings)).toEqual({
			background: {
				mode: 'gradient',
				solidColor: '#aabbcc',
				gradientTopColor: '#112233',
				gradientBottomColor: '#ddeeff'
			},
			grid: DEFAULT_CHART_APPEARANCE.grid,
			candles: DEFAULT_CANDLES_APPEARANCE
		});
		expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(stored);

		// Second restore is a no-op even if storage changed underneath
		storage.setItem(
			CHART_APPEARANCE_STORAGE_KEY,
			JSON.stringify({ background: { mode: 'solid', solidColor: '#000000' } })
		);
		settings.restore();
		expect(get(settings).background.mode).toBe('gradient');
		expect(get(settings).background.solidColor).toBe('#aabbcc');
	});

	it.each([
		[null, DEFAULT_CHART_APPEARANCE.background],
		['{broken', DEFAULT_CHART_APPEARANCE.background],
		['null', DEFAULT_CHART_APPEARANCE.background],
		['[]', DEFAULT_CHART_APPEARANCE.background],
		['{}', DEFAULT_CHART_APPEARANCE.background],
		[
			JSON.stringify({
				background: {
					mode: 'radial',
					solidColor: '#112233',
					gradientTopColor: 'not-a-color',
					gradientBottomColor: '#445566'
				}
			}),
			{
				mode: 'solid',
				solidColor: '#112233',
				gradientTopColor: DEFAULT_CHART_APPEARANCE.background.gradientTopColor,
				gradientBottomColor: '#445566'
			}
		],
		[
			JSON.stringify({
				background: {
					mode: 'gradient',
					solidColor: '#123',
					gradientTopColor: '#abcdef'
				}
			}),
			{
				mode: 'gradient',
				solidColor: DEFAULT_CHART_APPEARANCE.background.solidColor,
				gradientTopColor: '#abcdef',
				gradientBottomColor: DEFAULT_CHART_APPEARANCE.background.gradientBottomColor
			}
		]
	] as const)('recovers field-by-field from stored payload %s', (stored, expectedBackground) => {
		const storage = memoryStorage(stored);
		const settings = createChartAppearanceSettings(storage);
		settings.restore();
		expect(get(settings).background).toEqual(expectedBackground);
		expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(stored);
	});

	it('updates background mode and colors immediately, preserves solid and gradient colors independently, and persists to storage', () => {
		const storage = memoryStorage();
		const settings = createChartAppearanceSettings(storage);
		settings.restore();

		expect(settings.setSolidColor('#1A2B3C')).toBe(true);
		expect(settings.setBackgroundMode('gradient')).toBe(true);
		expect(settings.setGradientTopColor('#102030')).toBe(true);
		expect(settings.setGradientBottomColor('#405060')).toBe(true);

		expect(get(settings).background).toEqual({
			mode: 'gradient',
			solidColor: '#1a2b3c',
			gradientTopColor: '#102030',
			gradientBottomColor: '#405060'
		});

		// Switching back to solid preserves gradient colors and restores solid color
		expect(settings.setBackgroundMode('solid')).toBe(true);
		expect(get(settings).background).toEqual({
			mode: 'solid',
			solidColor: '#1a2b3c',
			gradientTopColor: '#102030',
			gradientBottomColor: '#405060'
		});
		expect(JSON.parse(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)!)).toEqual(get(settings));
	});

	it('rejects invalid mode and color mutations without changing state or storage', () => {
		const storage = memoryStorage();
		const settings = createChartAppearanceSettings(storage);
		settings.restore();
		settings.setSolidColor('#112233');
		const before = storage.getItem(CHART_APPEARANCE_STORAGE_KEY);

		expect(settings.setBackgroundMode('radial')).toBe(false);
		expect(settings.setBackgroundMode(null)).toBe(false);
		expect(settings.setSolidColor('#123')).toBe(false);
		expect(settings.setSolidColor('rgb(0,0,0)')).toBe(false);
		expect(settings.setGradientTopColor(42)).toBe(false);
		expect(settings.setGradientBottomColor('#zzzzzz')).toBe(false);

		expect(get(settings).background.solidColor).toBe('#112233');
		expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(before);
	});

	it('resets Chart Appearance to defaults immediately and persists the reset', () => {
		const storage = memoryStorage();
		const settings = createChartAppearanceSettings(storage);
		settings.restore();

		settings.setBackgroundMode('gradient');
		settings.setSolidColor('#abcdef');
		settings.setGradientTopColor('#111111');
		settings.setGradientBottomColor('#222222');

		settings.reset();

		expect(get(settings)).toEqual(DEFAULT_CHART_APPEARANCE);
		expect(JSON.parse(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)!)).toEqual(
			DEFAULT_CHART_APPEARANCE
		);
	});

	it.each(['unavailable', 'reads throw', 'writes throw'] as const)(
		'continues working cleanly when storage is %s',
		(mode) => {
			const storage: StorageLike | null =
				mode === 'unavailable'
					? null
					: mode === 'reads throw'
						? {
								getItem: () => {
									throw new Error('blocked');
								},
								setItem: () => {}
							}
						: {
								getItem: () => null,
								setItem: () => {
									throw new Error('quota');
								}
							};
			const settings = createChartAppearanceSettings(storage);
			settings.restore();
			expect(settings.setSolidColor('#223344')).toBe(true);
			expect(get(settings).background.solidColor).toBe('#223344');
			settings.reset();
			expect(get(settings)).toEqual(DEFAULT_CHART_APPEARANCE);
		}
	);

	it('derives effective top/bottom background colors and ChartTheme for solid and gradient modes', () => {
		const solidAppearance = {
			...DEFAULT_CHART_APPEARANCE,
			background: {
				mode: 'solid' as const,
				solidColor: '#112233',
				gradientTopColor: '#aa0000',
				gradientBottomColor: '#0000aa'
			}
		};
		expect(getEffectiveTopBackgroundColor(solidAppearance)).toBe('#112233');
		expect(getEffectiveBottomBackgroundColor(solidAppearance)).toBe('#112233');
		const solidTheme = deriveChartTheme(solidAppearance);
		expect(solidTheme.background).toBe('#112233');
		expect(solidTheme.backgroundGradient).toBeNull();

		const gradientAppearance = {
			...DEFAULT_CHART_APPEARANCE,
			background: {
				mode: 'gradient' as const,
				solidColor: '#112233',
				gradientTopColor: '#aa0000',
				gradientBottomColor: '#0000aa'
			}
		};
		expect(getEffectiveTopBackgroundColor(gradientAppearance)).toBe('#aa0000');
		expect(getEffectiveBottomBackgroundColor(gradientAppearance)).toBe('#0000aa');
		const gradientTheme = deriveChartTheme(gradientAppearance);
		expect(gradientTheme.background).toBe('#aa0000');
		expect(gradientTheme.backgroundGradient).toEqual({
			top: '#aa0000',
			bottom: '#0000aa'
		});
	});

	it('defaults grid appearance to mode both with #2a2e39 at 55% opacity for both axes', () => {
		const settings = createChartAppearanceSettings(memoryStorage());
		expect(get(settings).grid).toEqual({
			mode: 'both',
			vertical: { color: '#2a2e39', opacity: 55 },
			horizontal: { color: '#2a2e39', opacity: 55 }
		});
	});

	it.each([
		[
			null,
			{
				mode: 'both',
				vertical: { color: '#2a2e39', opacity: 55 },
				horizontal: { color: '#2a2e39', opacity: 55 }
			}
		],
		[
			JSON.stringify({
				grid: {
					mode: 'vertical',
					vertical: { color: '#AABBCC', opacity: 80 },
					horizontal: { color: '#112233', opacity: 25 }
				}
			}),
			{
				mode: 'vertical',
				vertical: { color: '#aabbcc', opacity: 80 },
				horizontal: { color: '#112233', opacity: 25 }
			}
		],
		[
			JSON.stringify({
				grid: {
					mode: 'diagonal',
					vertical: { color: '#ff0000', opacity: 120 },
					horizontal: { color: 'bad', opacity: 0 }
				}
			}),
			{
				mode: 'both',
				vertical: { color: '#ff0000', opacity: 55 },
				horizontal: { color: '#2a2e39', opacity: 0 }
			}
		],
		[
			JSON.stringify({
				grid: {
					mode: 'none',
					vertical: { color: '#00ff00', opacity: -5 },
					horizontal: { color: '#0000ff', opacity: '50' }
				}
			}),
			{
				mode: 'none',
				vertical: { color: '#00ff00', opacity: 55 },
				horizontal: { color: '#0000ff', opacity: 55 }
			}
		]
	] as const)(
		'recovers grid appearance field-by-field from stored payload %s',
		(stored, expectedGrid) => {
			const storage = memoryStorage(stored);
			const settings = createChartAppearanceSettings(storage);
			settings.restore();
			expect(get(settings).grid).toEqual(expectedGrid);
			expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(stored);
		}
	);

	it('updates grid visibility mode, colors, and opacities immediately, preserves axis values across mode switches, and rejects invalid inputs', () => {
		const storage = memoryStorage();
		const settings = createChartAppearanceSettings(storage);
		settings.restore();

		expect(settings.setVerticalGridColor('#FF00AA')).toBe(true);
		expect(settings.setVerticalGridOpacity(90)).toBe(true);
		expect(settings.setHorizontalGridColor('#00AAFF')).toBe(true);
		expect(settings.setHorizontalGridOpacity(30)).toBe(true);
		expect(settings.setGridMode('vertical')).toBe(true);

		expect(get(settings).grid).toEqual({
			mode: 'vertical',
			vertical: { color: '#ff00aa', opacity: 90 },
			horizontal: { color: '#00aaff', opacity: 30 }
		});
		expect(JSON.parse(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)!)).toEqual(get(settings));

		// Switching to none and back to both retains saved colors and opacities
		expect(settings.setGridMode('none')).toBe(true);
		expect(settings.setGridMode('both')).toBe(true);
		expect(get(settings).grid).toEqual({
			mode: 'both',
			vertical: { color: '#ff00aa', opacity: 90 },
			horizontal: { color: '#00aaff', opacity: 30 }
		});

		const beforeInvalid = storage.getItem(CHART_APPEARANCE_STORAGE_KEY);
		expect(settings.setGridMode('diagonal')).toBe(false);
		expect(settings.setVerticalGridColor('#123')).toBe(false);
		expect(settings.setHorizontalGridColor('blue')).toBe(false);
		expect(settings.setVerticalGridOpacity(-1)).toBe(false);
		expect(settings.setVerticalGridOpacity(101)).toBe(false);
		expect(settings.setHorizontalGridOpacity(Number.NaN)).toBe(false);
		expect(settings.setHorizontalGridOpacity('50')).toBe(false);

		expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(beforeInvalid);

		// Reset restores grid defaults too
		settings.reset();
		expect(get(settings).grid).toEqual({
			mode: 'both',
			vertical: { color: '#2a2e39', opacity: 55 },
			horizontal: { color: '#2a2e39', opacity: 55 }
		});
	});

	it('derives verticalGridLine and horizontalGridLine in ChartTheme according to grid visibility mode, color, and opacity', () => {
		const baseGrid = {
			vertical: { color: '#ff0000', opacity: 80 },
			horizontal: { color: '#00ff00', opacity: 40 }
		};

		const bothTheme = deriveChartTheme({
			...DEFAULT_CHART_APPEARANCE,
			grid: { mode: 'both', ...baseGrid }
		});
		expect(bothTheme.verticalGridLine).toBe('rgba(255, 0, 0, 0.8)');
		expect(bothTheme.horizontalGridLine).toBe('rgba(0, 255, 0, 0.4)');

		const verticalOnlyTheme = deriveChartTheme({
			...DEFAULT_CHART_APPEARANCE,
			grid: { mode: 'vertical', ...baseGrid }
		});
		expect(verticalOnlyTheme.verticalGridLine).toBe('rgba(255, 0, 0, 0.8)');
		expect(verticalOnlyTheme.horizontalGridLine).toBeNull();

		const horizontalOnlyTheme = deriveChartTheme({
			...DEFAULT_CHART_APPEARANCE,
			grid: { mode: 'horizontal', ...baseGrid }
		});
		expect(horizontalOnlyTheme.verticalGridLine).toBeNull();
		expect(horizontalOnlyTheme.horizontalGridLine).toBe('rgba(0, 255, 0, 0.4)');

		const noneTheme = deriveChartTheme({
			...DEFAULT_CHART_APPEARANCE,
			grid: { mode: 'none', ...baseGrid }
		});
		expect(noneTheme.verticalGridLine).toBeNull();
		expect(noneTheme.horizontalGridLine).toBeNull();
	});

	it('defaults Candle Body, Border, and Wick to enabled with #26a69a bullish and #ef5350 bearish', () => {
		const settings = createChartAppearanceSettings(memoryStorage());
		expect(get(settings).candles).toEqual({
			body: { enabled: true, bullish: '#26a69a', bearish: '#ef5350' },
			border: { enabled: true, bullish: '#26a69a', bearish: '#ef5350' },
			wick: { enabled: true, bullish: '#26a69a', bearish: '#ef5350' }
		});
	});

	it('recovers Candle appearance fields independently from partial or malformed stored payloads', () => {
		const stored = JSON.stringify({
			candles: {
				body: { enabled: false, bullish: '#00AAFF', bearish: 'invalid' },
				border: { enabled: 'yes', bullish: '#123', bearish: '#FF8800' },
				wick: null
			}
		});
		const storage = memoryStorage(stored);
		const settings = createChartAppearanceSettings(storage);
		settings.restore();

		expect(get(settings).candles).toEqual({
			body: { enabled: false, bullish: '#00aaff', bearish: '#ef5350' },
			border: { enabled: true, bullish: '#26a69a', bearish: '#ff8800' },
			wick: { enabled: true, bullish: '#26a69a', bearish: '#ef5350' }
		});
		expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(stored);
	});

	it('updates Candle part toggles and colors, retains colors when disabled, rejects invalid inputs, and resets with Canvas settings', () => {
		const storage = memoryStorage();
		const settings = createChartAppearanceSettings(storage);
		settings.restore();

		expect(settings.setCandlePartColor('body', 'bullish', '#10B981')).toBe(true);
		expect(settings.setCandlePartColor('body', 'bearish', '#F43F5E')).toBe(true);
		expect(settings.setCandlePartColor('border', 'bullish', '#0EA5E9')).toBe(true);
		expect(settings.setCandlePartColor('wick', 'bearish', '#F59E0B')).toBe(true);
		expect(settings.setCandlePartEnabled('body', false)).toBe(true);

		expect(get(settings).candles.body).toEqual({
			enabled: false,
			bullish: '#10b981',
			bearish: '#f43f5e'
		});

		// Re-enabling retains saved colors
		expect(settings.setCandlePartEnabled('body', true)).toBe(true);
		expect(get(settings).candles.body).toEqual({
			enabled: true,
			bullish: '#10b981',
			bearish: '#f43f5e'
		});

		const persistedBeforeInvalid = storage.getItem(CHART_APPEARANCE_STORAGE_KEY);
		expect(settings.setCandlePartEnabled('shadow', false)).toBe(false);
		expect(settings.setCandlePartEnabled('body', 'false')).toBe(false);
		expect(settings.setCandlePartColor('body', 'neutral', '#ffffff')).toBe(false);
		expect(settings.setCandlePartColor('wick', 'bullish', 'not-hex')).toBe(false);
		expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBe(persistedBeforeInvalid);

		settings.setSolidColor('#223344');
		settings.reset();
		expect(get(settings)).toEqual(DEFAULT_CHART_APPEARANCE);
	});

	it('derives volume at 32% opacity and last-price colors from configured Body colors even when Body is disabled', () => {
		const appearance = {
			...DEFAULT_CHART_APPEARANCE,
			candles: {
				body: { enabled: false, bullish: '#00ff88', bearish: '#ff0066' },
				border: { enabled: true, bullish: '#112233', bearish: '#445566' },
				wick: { enabled: true, bullish: '#778899', bearish: '#aabbcc' }
			}
		};

		const theme = deriveChartTheme(appearance);
		expect(theme.bullish).toBe('#00ff88');
		expect(theme.bearish).toBe('#ff0066');
		expect(theme.bullishVolume).toBe('rgba(0, 255, 136, 0.32)');
		expect(theme.bearishVolume).toBe('rgba(255, 0, 102, 0.32)');
		expect(theme.candles).toEqual(appearance.candles);
		// Bright green #00ff88 gets dark ink; vivid dark-ish pink #ff0066 gets light ink
		expect(theme.lastPriceBullishText).toBe('#131722');
		expect(theme.lastPriceBearishText).toBe('#ffffff');
	});

	it('selects dark or light last-price badge ink based on relative luminance', () => {
		expect(getRelativeLuminance('#000000')).toBeCloseTo(0, 5);
		expect(getRelativeLuminance('#ffffff')).toBeCloseTo(1, 5);

		// Default candle colors keep light (white) ink
		expect(getLastPriceBadgeInk('#26a69a').primary).toBe('#ffffff');
		expect(getLastPriceBadgeInk('#ef5350').primary).toBe('#ffffff');
		expect(getLastPriceBadgeInk('#131722').primary).toBe('#ffffff');
		expect(getLastPriceBadgeInk('#1d4ed8').primary).toBe('#ffffff');

		// Bright and pastel colors switch to dark ink for legibility
		expect(getLastPriceBadgeInk('#ffffff').primary).toBe('#131722');
		expect(getLastPriceBadgeInk('#ffff00').primary).toBe('#131722');
		expect(getLastPriceBadgeInk('#facc15').primary).toBe('#131722');
		expect(getLastPriceBadgeInk('#a5f3fc').primary).toBe('#131722');
		expect(getLastPriceBadgeInk('#4ade80').primary).toBe('#131722');
		expect(getLastPriceBadgeInk('#ffff00').secondary).toBe('rgba(19, 23, 34, 0.85)');
		expect(getLastPriceBadgeInk('#26a69a').secondary).toBe('rgba(255, 255, 255, 0.9)');
	});
});

it('previews fractional grid opacity without saving until release', () => {
	const storage = memoryStorage();
	const settings = createChartAppearanceSettings(storage);
	settings.setVerticalGridOpacity(3.2, true);
	expect(get(settings).grid.vertical.opacity).toBe(3.2);
	expect(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)).toBeNull();
	settings.setVerticalGridOpacity(3.2);
	expect(JSON.parse(storage.getItem(CHART_APPEARANCE_STORAGE_KEY)!)).toMatchObject({
		grid: { vertical: { opacity: 3.2 } }
	});
});
