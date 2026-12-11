import { get, writable } from 'svelte/store';
import type { StorageLike } from './preferences';
import { DEFAULT_CHART_THEME, type ChartTheme } from './types';

export const CHART_APPEARANCE_STORAGE_KEY = 'tradingeye:chart-appearance';

export type BackgroundMode = 'solid' | 'gradient';

export interface BackgroundAppearance {
	readonly mode: BackgroundMode;
	readonly solidColor: string;
	readonly gradientTopColor: string;
	readonly gradientBottomColor: string;
}

export interface ChartAppearance {
	readonly background: BackgroundAppearance;
}

export const DEFAULT_BACKGROUND_APPEARANCE: BackgroundAppearance = {
	mode: 'solid',
	solidColor: '#131722',
	gradientTopColor: '#131722',
	gradientBottomColor: '#1e222d'
};

export const DEFAULT_CHART_APPEARANCE: ChartAppearance = {
	background: DEFAULT_BACKGROUND_APPEARANCE
};

export function isValidHexColor(value: unknown): value is string {
	return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

export function isValidBackgroundMode(value: unknown): value is BackgroundMode {
	return value === 'solid' || value === 'gradient';
}

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function normalizeColor(value: unknown, fallback: string): string {
	return isValidHexColor(value) ? value.toLowerCase() : fallback;
}

function normalizeBackgroundAppearance(value: unknown): BackgroundAppearance {
	const candidate = asRecord(value);
	return {
		mode: isValidBackgroundMode(candidate.mode)
			? candidate.mode
			: DEFAULT_BACKGROUND_APPEARANCE.mode,
		solidColor: normalizeColor(candidate.solidColor, DEFAULT_BACKGROUND_APPEARANCE.solidColor),
		gradientTopColor: normalizeColor(
			candidate.gradientTopColor,
			DEFAULT_BACKGROUND_APPEARANCE.gradientTopColor
		),
		gradientBottomColor: normalizeColor(
			candidate.gradientBottomColor,
			DEFAULT_BACKGROUND_APPEARANCE.gradientBottomColor
		)
	};
}

/** Restore each section and field independently so malformed values do not wipe valid ones. */
export function normalizeChartAppearance(value: unknown): ChartAppearance {
	const candidate = asRecord(value);
	return {
		background: normalizeBackgroundAppearance(candidate.background)
	};
}

export function getEffectiveTopBackgroundColor(appearance: ChartAppearance): string {
	return appearance.background.mode === 'gradient'
		? appearance.background.gradientTopColor
		: appearance.background.solidColor;
}

export function getEffectiveBottomBackgroundColor(appearance: ChartAppearance): string {
	return appearance.background.mode === 'gradient'
		? appearance.background.gradientBottomColor
		: appearance.background.solidColor;
}

export function deriveChartTheme(appearance: ChartAppearance): ChartTheme {
	return {
		...DEFAULT_CHART_THEME,
		background: getEffectiveTopBackgroundColor(appearance),
		backgroundGradient:
			appearance.background.mode === 'gradient'
				? {
						top: appearance.background.gradientTopColor,
						bottom: appearance.background.gradientBottomColor
					}
				: null
	};
}

function getDefaultStorage(): StorageLike | null {
	if (typeof window === 'undefined') return null;
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

export function loadChartAppearance(
	storage: StorageLike | null = getDefaultStorage()
): ChartAppearance {
	if (!storage) return normalizeChartAppearance(undefined);
	try {
		const raw = storage.getItem(CHART_APPEARANCE_STORAGE_KEY);
		if (!raw) return normalizeChartAppearance(undefined);
		return normalizeChartAppearance(JSON.parse(raw));
	} catch {
		return normalizeChartAppearance(undefined);
	}
}

export function saveChartAppearance(
	appearance: ChartAppearance,
	storage: StorageLike | null = getDefaultStorage()
): void {
	if (!storage) return;
	try {
		storage.setItem(CHART_APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
	} catch {
		// Ignore quota or privacy storage errors so UI state still works.
	}
}

/** Each page creates its own owner; construction is safe during server rendering. */
export function createChartAppearanceSettings(storage?: StorageLike | null) {
	const state = writable<ChartAppearance>(normalizeChartAppearance(undefined));
	let restored = false;

	function updateBackground(patch: Partial<BackgroundAppearance>): void {
		const previous = get(state);
		const next: ChartAppearance = {
			...previous,
			background: { ...previous.background, ...patch }
		};
		state.set(next);
		saveChartAppearance(next, storage);
	}

	return {
		subscribe: state.subscribe,
		setBackgroundMode(this: void, mode: unknown): boolean {
			if (!isValidBackgroundMode(mode)) return false;
			updateBackground({ mode });
			return true;
		},
		setSolidColor(this: void, color: unknown): boolean {
			if (!isValidHexColor(color)) return false;
			updateBackground({ solidColor: color.toLowerCase() });
			return true;
		},
		setGradientTopColor(this: void, color: unknown): boolean {
			if (!isValidHexColor(color)) return false;
			updateBackground({ gradientTopColor: color.toLowerCase() });
			return true;
		},
		setGradientBottomColor(this: void, color: unknown): boolean {
			if (!isValidHexColor(color)) return false;
			updateBackground({ gradientBottomColor: color.toLowerCase() });
			return true;
		},
		reset(this: void): void {
			const defaults = normalizeChartAppearance(undefined);
			state.set(defaults);
			saveChartAppearance(defaults, storage);
		},
		restore(this: void): void {
			if (restored) return;
			restored = true;
			state.set(loadChartAppearance(storage));
		}
	};
}
