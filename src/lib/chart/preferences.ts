import type { PriceScaleMode } from './types';

export const PRICE_SCALE_STORAGE_KEY = 'tradingeye:price-scale';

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
