import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import {
	CHART_APPEARANCE_STORAGE_KEY,
	createChartAppearanceSettings,
	DEFAULT_CHART_APPEARANCE,
	deriveChartTheme,
	getEffectiveBottomBackgroundColor,
	getEffectiveTopBackgroundColor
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
			}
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
});
