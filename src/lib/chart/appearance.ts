import { get, writable } from 'svelte/store';
import { hexToRgba } from './drawings';
import type { StorageLike } from './preferences';
import {
	DEFAULT_CHART_THEME,
	type ChartCandlePartTheme,
	type ChartCandlesTheme,
	type ChartTheme
} from './types';

export const CHART_APPEARANCE_STORAGE_KEY = 'tradingeye:chart-appearance';

export type BackgroundMode = 'solid' | 'gradient';
export type CandlePart = 'body' | 'border' | 'wick';
export type CandleSide = 'bullish' | 'bearish';

export interface BackgroundAppearance {
	readonly mode: BackgroundMode;
	readonly solidColor: string;
	readonly gradientTopColor: string;
	readonly gradientBottomColor: string;
}

export type CandlePartAppearance = ChartCandlePartTheme;
export type CandlesAppearance = ChartCandlesTheme;

export interface ChartAppearance {
	readonly background: BackgroundAppearance;
	readonly candles: CandlesAppearance;
}

export const DEFAULT_BACKGROUND_APPEARANCE: BackgroundAppearance = {
	mode: 'solid',
	solidColor: '#131722',
	gradientTopColor: '#131722',
	gradientBottomColor: '#1e222d'
};

export const DEFAULT_CANDLE_PART_APPEARANCE: CandlePartAppearance = {
	enabled: true,
	bullish: '#26a69a',
	bearish: '#ef5350'
};

export const DEFAULT_CANDLES_APPEARANCE: CandlesAppearance = {
	body: { ...DEFAULT_CANDLE_PART_APPEARANCE },
	border: { ...DEFAULT_CANDLE_PART_APPEARANCE },
	wick: { ...DEFAULT_CANDLE_PART_APPEARANCE }
};

export const DEFAULT_CHART_APPEARANCE: ChartAppearance = {
	background: DEFAULT_BACKGROUND_APPEARANCE,
	candles: DEFAULT_CANDLES_APPEARANCE
};

const VOLUME_OPACITY = 0.32;
const LUMINANCE_DARK_INK_THRESHOLD = 0.4;

export function isValidHexColor(value: unknown): value is string {
	return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

export function isValidBackgroundMode(value: unknown): value is BackgroundMode {
	return value === 'solid' || value === 'gradient';
}

export function isValidCandlePart(value: unknown): value is CandlePart {
	return value === 'body' || value === 'border' || value === 'wick';
}

export function isValidCandleSide(value: unknown): value is CandleSide {
	return value === 'bullish' || value === 'bearish';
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

function normalizeCandlePartAppearance(
	value: unknown,
	fallback: CandlePartAppearance
): CandlePartAppearance {
	const candidate = asRecord(value);
	return {
		enabled: typeof candidate.enabled === 'boolean' ? candidate.enabled : fallback.enabled,
		bullish: normalizeColor(candidate.bullish, fallback.bullish),
		bearish: normalizeColor(candidate.bearish, fallback.bearish)
	};
}

function normalizeCandlesAppearance(value: unknown): CandlesAppearance {
	const candidate = asRecord(value);
	return {
		body: normalizeCandlePartAppearance(candidate.body, DEFAULT_CANDLES_APPEARANCE.body),
		border: normalizeCandlePartAppearance(candidate.border, DEFAULT_CANDLES_APPEARANCE.border),
		wick: normalizeCandlePartAppearance(candidate.wick, DEFAULT_CANDLES_APPEARANCE.wick)
	};
}

/** Restore each section and field independently so malformed values do not wipe valid ones. */
export function normalizeChartAppearance(value: unknown): ChartAppearance {
	const candidate = asRecord(value);
	return {
		background: normalizeBackgroundAppearance(candidate.background),
		candles: normalizeCandlesAppearance(candidate.candles)
	};
}

function linearizeChannel(channel255: number): number {
	const srgb = channel255 / 255;
	return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** Compute WCAG 2.x relative luminance (0 = black, 1 = white) for a #rrggbb color. */
export function getRelativeLuminance(hex: string): number {
	if (!isValidHexColor(hex)) return 0;
	const r = parseInt(hex.slice(1, 3), 16);
	const g = parseInt(hex.slice(3, 5), 16);
	const b = parseInt(hex.slice(5, 7), 16);
	return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

export interface BadgeInkColors {
	readonly primary: string;
	readonly secondary: string;
}

/** Choose dark or light ink for the last-price badge based on background luminance. */
export function getLastPriceBadgeInk(backgroundHex: string): BadgeInkColors {
	if (getRelativeLuminance(backgroundHex) > LUMINANCE_DARK_INK_THRESHOLD) {
		return {
			primary: '#131722',
			secondary: 'rgba(19, 23, 34, 0.85)'
		};
	}
	return {
		primary: '#ffffff',
		secondary: 'rgba(255, 255, 255, 0.9)'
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
	const bullishBody = appearance.candles.body.bullish;
	const bearishBody = appearance.candles.body.bearish;
	const bullishInk = getLastPriceBadgeInk(bullishBody);
	const bearishInk = getLastPriceBadgeInk(bearishBody);

	return {
		...DEFAULT_CHART_THEME,
		background: getEffectiveTopBackgroundColor(appearance),
		backgroundGradient:
			appearance.background.mode === 'gradient'
				? {
						top: appearance.background.gradientTopColor,
						bottom: appearance.background.gradientBottomColor
					}
				: null,
		bullish: bullishBody,
		bearish: bearishBody,
		bullishVolume: hexToRgba(bullishBody, VOLUME_OPACITY),
		bearishVolume: hexToRgba(bearishBody, VOLUME_OPACITY),
		candles: appearance.candles,
		lastPriceBullishText: bullishInk.primary,
		lastPriceBullishCountdownText: bullishInk.secondary,
		lastPriceBearishText: bearishInk.primary,
		lastPriceBearishCountdownText: bearishInk.secondary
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

	function updateCandlePart(part: CandlePart, patch: Partial<CandlePartAppearance>): void {
		const previous = get(state);
		const next: ChartAppearance = {
			...previous,
			candles: {
				...previous.candles,
				[part]: { ...previous.candles[part], ...patch }
			}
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
		setCandlePartEnabled(this: void, part: unknown, enabled: unknown): boolean {
			if (!isValidCandlePart(part) || typeof enabled !== 'boolean') return false;
			updateCandlePart(part, { enabled });
			return true;
		},
		setCandlePartColor(this: void, part: unknown, side: unknown, color: unknown): boolean {
			if (!isValidCandlePart(part) || !isValidCandleSide(side) || !isValidHexColor(color)) {
				return false;
			}
			updateCandlePart(part, { [side]: color.toLowerCase() });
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
