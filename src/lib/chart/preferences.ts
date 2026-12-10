import {
	DEFAULT_RECTANGLE_STYLE,
	validateRectangleStyle,
	type Drawing,
	type RectangleStyle
} from '#lib/types/drawings.ts';
import type { PriceScaleMode } from './types';

export const PRICE_SCALE_STORAGE_KEY = 'tradingeye:price-scale';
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
		case 'rectangle':
			if ('borderColor' in style) saveDefaultRectangleStyle(style, storage);
			return;
	}
}
