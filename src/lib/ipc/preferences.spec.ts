import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHART_APPEARANCE } from '#lib/chart/appearance.ts';
import { DEFAULT_RSI_PANE_HEIGHT } from '#lib/chart/rsiPaneHeight.ts';
import { DEFAULT_RSI_THRESHOLDS } from '#lib/chart/rsi.ts';
import { DEFAULT_RSI_APPEARANCE } from '#lib/indicators/appearance.ts';
import { DEFAULT_RSI_PATTERN_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE
} from '#lib/types/drawings.ts';
import { DEFAULT_INSTRUMENT, DEFAULT_TIMEFRAME } from '#lib/types/market.ts';
import { loadPreferences, savePreferences } from './preferences.ts';
import type { DesktopPreferences } from './types.ts';

function samplePreferences(): DesktopPreferences {
	return {
		lockAllDrawings: false,
		instrument: DEFAULT_INSTRUMENT,
		timeframe: DEFAULT_TIMEFRAME,
		chartAppearance: DEFAULT_CHART_APPEARANCE,
		indicatorPreferences: {
			rsi: {
				enabled: false,
				length: 14,
				...DEFAULT_RSI_PATTERN_SETTINGS,
				thresholds: DEFAULT_RSI_THRESHOLDS,
				appearance: DEFAULT_RSI_APPEARANCE
			},
			bollinger: {
				enabled: false,
				length: 20,
				multiplier: 2
			}
		},
		rsiPaneHeight: DEFAULT_RSI_PANE_HEIGHT,
		priceScale: { autoFit: true, mode: 'linear' },
		timezone: 'local',
		magnetMode: { enabled: false, strength: 'weak' },
		drawingDefaults: {
			rectangle: DEFAULT_RECTANGLE_STYLE,
			fibonacciRetracement: DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			ray: DEFAULT_RAY_STYLE
		}
	};
}

describe('preferences IPC adapter', () => {
	it('loads validated desktop preferences and preserves optional warning', async () => {
		const prefs = samplePreferences();
		const invoke = vi.fn().mockResolvedValue({
			preferences: prefs,
			warning: 'Saved preferences file is malformed.'
		});

		const result = await loadPreferences(invoke);

		expect(invoke).toHaveBeenCalledWith('load_preferences');
		expect(result).toEqual({
			preferences: prefs,
			warning: 'Saved preferences file is malformed.'
		});
	});

	it('rejects malformed load_preferences payloads with internal error', async () => {
		const invoke = vi.fn().mockResolvedValue({ preferences: null, warning: 123 });

		await expect(loadPreferences(invoke)).rejects.toMatchObject({
			code: 'internal',
			message: 'Invalid preferences payload received from desktop backend.'
		});
	});

	it('invokes save_preferences with named preferences argument', async () => {
		const prefs = samplePreferences();
		const invoke = vi.fn().mockResolvedValue(null);

		await savePreferences(prefs, invoke);

		expect(invoke).toHaveBeenCalledWith('save_preferences', { preferences: prefs });
	});

	it('preserves structured storage_failure and invalid_input rejections on save', async () => {
		const prefs = samplePreferences();
		const invoke = vi.fn().mockRejectedValue({
			code: 'storage_failure',
			message: 'Preferences could not be saved.'
		});

		await expect(savePreferences(prefs, invoke)).rejects.toMatchObject({
			code: 'storage_failure',
			message: 'Preferences could not be saved.'
		});
	});
});
