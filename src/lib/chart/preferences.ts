import { isValidSwingStrength, isValidRsiPatternSpan } from './rsiPatterns';
import { normalizeRsiAppearance, type RsiAppearance } from '#lib/indicators/appearance.ts';
import {
	DEFAULT_RSI_PATTERN_SETTINGS,
	isValidAppliedRsiSettings
} from '#lib/indicators/appliedSettings.ts';
import {
	isValidBollingerLength,
	isValidBollingerMultiplier,
	type BollingerSettings
} from './bollinger';
import {
	DEFAULT_HORIZONTAL_LINE_STYLE,
	validateHorizontalLineStyle,
	type HorizontalLineStyle,
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_RAY_STYLE,
	validateRayStyle,
	type RayStyle,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	validateFibonacciRetracementStyle,
	type FibonacciRetracementStyle,
	validateRectangleStyle,
	type Drawing,
	type RectangleStyle
} from '#lib/types/drawings.ts';
import type { PriceScaleMode } from './types';
import {
	isValidRsiLength,
	isValidRsiThresholds,
	DEFAULT_RSI_THRESHOLDS,
	type RsiThresholds
} from './rsi';
import { DEFAULT_RSI_PANE_HEIGHT, isValidRsiPaneHeight } from './rsiPaneHeight';

export const PRICE_SCALE_STORAGE_KEY = 'tradingeye:price-scale';
export const FIBONACCI_STYLE_STORAGE_KEY = 'tradingeye:fibonacci-retracement-style';
export const HORIZONTAL_LINE_STYLE_STORAGE_KEY = 'tradingeye:horizontal-line-style';
export const RAY_STYLE_STORAGE_KEY = 'tradingeye:ray-style';
export const RECTANGLE_STYLE_STORAGE_KEY = 'tradingeye:rectangle-style';

export interface PriceScalePreferences {
	autoFit: boolean;
	mode: PriceScaleMode;
}

export interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

const DEFAULT_PREFERENCES: PriceScalePreferences = {
	autoFit: true,
	mode: 'linear'
};

function getDefaultStorage(): StorageLike | null {
	if (typeof window === 'undefined') return null;
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

export function loadPriceScalePreferences(
	storage: StorageLike | null = getDefaultStorage()
): PriceScalePreferences {
	if (!storage) return { ...DEFAULT_PREFERENCES };

	try {
		const raw = storage.getItem(PRICE_SCALE_STORAGE_KEY);
		if (!raw) return { ...DEFAULT_PREFERENCES };
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== 'object' || parsed === null) {
			return { ...DEFAULT_PREFERENCES };
		}
		const record = parsed as Record<string, unknown>;
		return {
			autoFit: typeof record.autoFit === 'boolean' ? record.autoFit : DEFAULT_PREFERENCES.autoFit,
			mode:
				record.mode === 'log' || record.mode === 'linear' ? record.mode : DEFAULT_PREFERENCES.mode
		};
	} catch {
		return { ...DEFAULT_PREFERENCES };
	}
}

export function savePriceScalePreferences(
	prefs: PriceScalePreferences,
	storage: StorageLike | null = getDefaultStorage()
): void {
	if (!storage) return;

	try {
		storage.setItem(PRICE_SCALE_STORAGE_KEY, JSON.stringify(prefs));
	} catch {
		// Ignore quota or privacy-mode storage errors
	}
}

export function loadDefaultRectangleStyle(
	storage: StorageLike | null = getDefaultStorage()
): RectangleStyle {
	if (!storage) return { ...DEFAULT_RECTANGLE_STYLE };

	try {
		const raw = storage.getItem(RECTANGLE_STYLE_STORAGE_KEY);
		if (!raw) return { ...DEFAULT_RECTANGLE_STYLE };
		const parsed: unknown = JSON.parse(raw);
		const validated = validateRectangleStyle(parsed, DEFAULT_RECTANGLE_STYLE);
		return validated.ok ? validated.value : { ...DEFAULT_RECTANGLE_STYLE };
	} catch {
		return { ...DEFAULT_RECTANGLE_STYLE };
	}
}

export function saveDefaultRectangleStyle(
	style: RectangleStyle,
	storage: StorageLike | null = getDefaultStorage()
): void {
	if (!storage) return;

	try {
		const validated = validateRectangleStyle(style, DEFAULT_RECTANGLE_STYLE);
		const normalized = validated.ok ? validated.value : DEFAULT_RECTANGLE_STYLE;
		storage.setItem(RECTANGLE_STYLE_STORAGE_KEY, JSON.stringify(normalized));
	} catch {
		// Ignore quota or privacy-mode storage errors
	}
}

export function saveDefaultDrawingStyle(
	drawing: Drawing,
	style: Drawing['style'],
	storage: StorageLike | null = getDefaultStorage()
): void {
	switch (drawing.type) {
		case 'horizontal_line':
			if ('showPriceLabel' in style) saveDefaultHorizontalLineStyle(style, storage);
			return;
		case 'ray':
			if ('lineStyle' in style && !('showPriceLabel' in style)) saveDefaultRayStyle(style, storage);
			return;
		case 'fibonacci_retracement':
			if ('levels' in style) saveDefaultFibonacciStyle(style, storage);
			return;
		case 'rectangle':
			if ('borderColor' in style) saveDefaultRectangleStyle(style, storage);
			return;
	}
}

export function loadDefaultFibonacciStyle(
	storage: StorageLike | null = getDefaultStorage()
): FibonacciRetracementStyle {
	try {
		const raw: unknown = JSON.parse(storage?.getItem(FIBONACCI_STYLE_STORAGE_KEY) ?? '{}');
		let style = structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE);
		if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return style;
		const record = raw as Record<string, unknown>;
		// Validate each preference independently so one outdated field cannot discard valid choices.
		for (const key of Object.keys(style)) {
			if (!(key in record)) continue;
			const result = validateFibonacciRetracementStyle({ [key]: record[key] }, style);
			if (result.ok) style = result.value;
		}
		return style;
	} catch {
		return structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE);
	}
}

export function saveDefaultFibonacciStyle(
	style: FibonacciRetracementStyle,
	storage: StorageLike | null = getDefaultStorage()
): void {
	try {
		const result = validateFibonacciRetracementStyle(style);
		storage?.setItem(
			FIBONACCI_STYLE_STORAGE_KEY,
			JSON.stringify(result.ok ? result.value : DEFAULT_FIBONACCI_RETRACEMENT_STYLE)
		);
	} catch {
		// Ignore quota or privacy-mode storage errors.
	}
}

// Keep pane size separate from RSI visibility/length so independent updates cannot overwrite them.
export const RSI_PANE_HEIGHT_STORAGE_KEY = 'tradingeye:rsi-pane-height';

export function loadRsiPaneHeight(storage: StorageLike | null = getDefaultStorage()): number {
	try {
		const value: unknown = JSON.parse(storage?.getItem(RSI_PANE_HEIGHT_STORAGE_KEY) ?? 'null');
		return isValidRsiPaneHeight(value) ? value : DEFAULT_RSI_PANE_HEIGHT;
	} catch {
		return DEFAULT_RSI_PANE_HEIGHT;
	}
}

export function saveRsiPaneHeight(
	fraction: number,
	storage: StorageLike | null = getDefaultStorage()
): void {
	try {
		storage?.setItem(RSI_PANE_HEIGHT_STORAGE_KEY, JSON.stringify(fraction));
	} catch {
		// Ignore quota or privacy-mode storage errors.
	}
}

export const RSI_STORAGE_KEY = 'tradingeye:rsi';

export interface RsiPreferences {
	swingStrength?: number;
	maxPatternSpan?: number;
	divergenceEnabled?: boolean;
	failureSwingsEnabled?: boolean;
	thresholds?: RsiThresholds;
	appearance?: RsiAppearance;
	enabled: boolean;
	length: number;
}

export function loadRsiPreferences(
	storage: StorageLike | null = getDefaultStorage()
): RsiPreferences {
	const defaults: RsiPreferences = {
		...DEFAULT_RSI_PATTERN_SETTINGS,
		enabled: false,
		length: 14,
		thresholds: { ...DEFAULT_RSI_THRESHOLDS },
		appearance: normalizeRsiAppearance(undefined)
	};
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(RSI_STORAGE_KEY) ?? 'null');
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return defaults;
		const record = parsed as Record<string, unknown>;
		return {
			enabled: typeof record.enabled === 'boolean' ? record.enabled : defaults.enabled,
			length: isValidRsiLength(record.length) ? record.length : defaults.length,
			swingStrength: isValidSwingStrength(record.swingStrength)
				? record.swingStrength
				: defaults.swingStrength,
			maxPatternSpan: isValidRsiPatternSpan(record.maxPatternSpan)
				? record.maxPatternSpan
				: defaults.maxPatternSpan,
			divergenceEnabled:
				typeof record.divergenceEnabled === 'boolean'
					? record.divergenceEnabled
					: defaults.divergenceEnabled,
			failureSwingsEnabled:
				typeof record.failureSwingsEnabled === 'boolean'
					? record.failureSwingsEnabled
					: defaults.failureSwingsEnabled,
			thresholds: isValidRsiThresholds(record.thresholds)
				? { ...record.thresholds }
				: { ...DEFAULT_RSI_THRESHOLDS },
			appearance: normalizeRsiAppearance(record.appearance)
		};
	} catch {
		return defaults;
	}
}

export function saveRsiPreferences(
	prefs: RsiPreferences,
	storage: StorageLike | null = getDefaultStorage()
): void {
	if (!isValidAppliedRsiSettings(prefs)) return;
	try {
		storage?.setItem(RSI_STORAGE_KEY, JSON.stringify(prefs));
	} catch {
		// Ignore quota or privacy-mode storage errors.
	}
}

export const BOLLINGER_STORAGE_KEY = 'tradingeye:bollinger';
export interface BollingerPreferences extends BollingerSettings {
	enabled: boolean;
}
export function loadBollingerPreferences(
	storage: StorageLike | null = getDefaultStorage()
): BollingerPreferences {
	const defaults = { enabled: false, length: 20, multiplier: 2 };
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(BOLLINGER_STORAGE_KEY) ?? 'null');
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return defaults;
		const record = parsed as Record<string, unknown>;
		return {
			enabled: typeof record.enabled === 'boolean' ? record.enabled : defaults.enabled,
			length: isValidBollingerLength(record.length) ? record.length : defaults.length,
			multiplier: isValidBollingerMultiplier(record.multiplier)
				? record.multiplier
				: defaults.multiplier
		};
	} catch {
		return defaults;
	}
}
export function saveBollingerPreferences(
	prefs: BollingerPreferences,
	storage: StorageLike | null = getDefaultStorage()
): void {
	if (!isValidBollingerLength(prefs.length) || !isValidBollingerMultiplier(prefs.multiplier))
		return;
	try {
		storage?.setItem(BOLLINGER_STORAGE_KEY, JSON.stringify(prefs));
	} catch {
		// Ignore quota or privacy-mode storage errors.
	}
}

export function loadDefaultRayStyle(storage: StorageLike | null = getDefaultStorage()): RayStyle {
	try {
		const raw: unknown = JSON.parse(storage?.getItem(RAY_STYLE_STORAGE_KEY) ?? '{}');
		const result = validateRayStyle(raw);
		return result.ok ? result.value : { ...DEFAULT_RAY_STYLE };
	} catch {
		return { ...DEFAULT_RAY_STYLE };
	}
}

export function saveDefaultRayStyle(
	style: RayStyle,
	storage: StorageLike | null = getDefaultStorage()
): void {
	try {
		const result = validateRayStyle(style);
		storage?.setItem(
			RAY_STYLE_STORAGE_KEY,
			JSON.stringify(result.ok ? result.value : DEFAULT_RAY_STYLE)
		);
	} catch {
		// Ignore quota or privacy-mode storage errors.
	}
}

export function loadDefaultHorizontalLineStyle(
	storage: StorageLike | null = getDefaultStorage()
): HorizontalLineStyle {
	try {
		const raw: unknown = JSON.parse(storage?.getItem(HORIZONTAL_LINE_STYLE_STORAGE_KEY) ?? '{}');
		const result = validateHorizontalLineStyle(raw);
		return result.ok ? result.value : { ...DEFAULT_HORIZONTAL_LINE_STYLE };
	} catch {
		return { ...DEFAULT_HORIZONTAL_LINE_STYLE };
	}
}

export function saveDefaultHorizontalLineStyle(
	style: HorizontalLineStyle,
	storage: StorageLike | null = getDefaultStorage()
): void {
	try {
		const result = validateHorizontalLineStyle(style);
		storage?.setItem(
			HORIZONTAL_LINE_STYLE_STORAGE_KEY,
			JSON.stringify(result.ok ? result.value : DEFAULT_HORIZONTAL_LINE_STYLE)
		);
	} catch {
		// Ignore quota or privacy-mode storage errors.
	}
}
