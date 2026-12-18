import { get, writable } from 'svelte/store';
import { hexToRgba } from './drawings';
import type { StorageLike } from './preferences';
import {
	DEFAULT_CHART_THEME,
	type CandlePartAppearance,
	type CandlesAppearance,
	type ChartTheme
} from './types';

export type { CandlePartAppearance, CandlesAppearance };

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

export interface ChartAppearanceActions {
	readonly setBackgroundMode: (mode: BackgroundMode) => void;
	readonly setSolidColor: (color: string) => void;
	readonly setGradientTopColor: (color: string) => void;
	readonly setGradientBottomColor: (color: string) => void;
	readonly setGridMode: (mode: GridVisibilityMode) => void;
	readonly setVerticalGridColor: (color: string) => void;
	readonly setVerticalGridOpacity: (opacity: number, preview?: boolean) => void;
	readonly setHorizontalGridColor: (color: string) => void;
	readonly setHorizontalGridOpacity: (opacity: number, preview?: boolean) => void;
	readonly setCandlePartEnabled: (part: CandlePart, enabled: boolean) => void;
	readonly setCandlePartColor: (part: CandlePart, side: CandleSide, color: string) => void;
}

export type GridVisibilityMode = 'both' | 'vertical' | 'horizontal' | 'none';

export interface GridAxisAppearance {
	readonly color: string;
	readonly opacity: number;
}

export interface GridAppearance {
	readonly mode: GridVisibilityMode;
	readonly vertical: GridAxisAppearance;
	readonly horizontal: GridAxisAppearance;
}

export interface ChartAppearance {
	readonly background: BackgroundAppearance;
	readonly grid: GridAppearance;
	readonly candles: CandlesAppearance;
}

export const DEFAULT_BACKGROUND_APPEARANCE: BackgroundAppearance = {
	mode: 'solid',
	solidColor: '#131722',
	gradientTopColor: '#131722',
	gradientBottomColor: '#1e222d'
};

export const DEFAULT_GRID_AXIS_APPEARANCE: GridAxisAppearance = {
	color: '#2a2e39',
	opacity: 55
};

export const DEFAULT_GRID_APPEARANCE: GridAppearance = {
	mode: 'both',
	vertical: { ...DEFAULT_GRID_AXIS_APPEARANCE },
	horizontal: { ...DEFAULT_GRID_AXIS_APPEARANCE }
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
	grid: DEFAULT_GRID_APPEARANCE,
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

export function isValidGridVisibilityMode(value: unknown): value is GridVisibilityMode {
	return value === 'both' || value === 'vertical' || value === 'horizontal' || value === 'none';
}

export function isValidOpacity(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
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

function normalizeGridAxisAppearance(value: unknown): GridAxisAppearance {
	const candidate = asRecord(value);
	return {
		color: normalizeColor(candidate.color, DEFAULT_GRID_AXIS_APPEARANCE.color),
		opacity: isValidOpacity(candidate.opacity)
			? candidate.opacity
			: DEFAULT_GRID_AXIS_APPEARANCE.opacity
	};
}

function normalizeGridAppearance(value: unknown): GridAppearance {
	const candidate = asRecord(value);
	return {
		mode: isValidGridVisibilityMode(candidate.mode) ? candidate.mode : DEFAULT_GRID_APPEARANCE.mode,
		vertical: normalizeGridAxisAppearance(candidate.vertical),
		horizontal: normalizeGridAxisAppearance(candidate.horizontal)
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
		grid: normalizeGridAppearance(candidate.grid),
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

function hexOpacityToRgba(hex: string, opacityPercent: number): string {
	return hexToRgba(hex, Number((opacityPercent / 100).toFixed(4)));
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
	const { mode, vertical, horizontal } = appearance.grid;
	const showVertical = mode === 'both' || mode === 'vertical';
	const showHorizontal = mode === 'both' || mode === 'horizontal';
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
		verticalGridLine: showVertical ? hexOpacityToRgba(vertical.color, vertical.opacity) : null,
		horizontalGridLine: showHorizontal
			? hexOpacityToRgba(horizontal.color, horizontal.opacity)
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

export interface ChartAppearanceSettingsOptions {
	initial?: ChartAppearance;
	onChange?: (appearance: ChartAppearance) => void;
}

/** Each page creates its own owner; construction is safe during server rendering. */
export function createChartAppearanceSettings(
	storage?: StorageLike | null,
	options?: ChartAppearanceSettingsOptions
) {
	const state = writable<ChartAppearance>(normalizeChartAppearance(options?.initial));
	let restored = options?.initial !== undefined;

	function commit(next: ChartAppearance): void {
		state.set(next);
		saveChartAppearance(next, storage);
		options?.onChange?.(next);
	}

	function updateBackground(patch: Partial<BackgroundAppearance>): void {
		const previous = get(state);
		const next: ChartAppearance = {
			...previous,
			background: { ...previous.background, ...patch }
		};
		commit(next);
	}

	function updateGrid(patch: Partial<GridAppearance>): void {
		const previous = get(state);
		const next: ChartAppearance = {
			...previous,
			grid: { ...previous.grid, ...patch }
		};
		commit(next);
	}

	function updateGridAxis(
		axis: 'vertical' | 'horizontal',
		patch: Partial<GridAxisAppearance>,
		preview = false
	): void {
		const previous = get(state);
		const next = {
			...previous,
			grid: { ...previous.grid, [axis]: { ...previous.grid[axis], ...patch } }
		};
		if (preview) state.set(next);
		else commit(next);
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
		commit(next);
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
		setGridMode(this: void, mode: unknown): boolean {
			if (!isValidGridVisibilityMode(mode)) return false;
			updateGrid({ mode });
			return true;
		},
		setVerticalGridColor(this: void, color: unknown): boolean {
			if (!isValidHexColor(color)) return false;
			updateGridAxis('vertical', { color: color.toLowerCase() });
			return true;
		},
		setVerticalGridOpacity(this: void, opacity: unknown, preview = false): boolean {
			if (!isValidOpacity(opacity)) return false;
			updateGridAxis('vertical', { opacity }, preview);
			return true;
		},
		setHorizontalGridColor(this: void, color: unknown): boolean {
			if (!isValidHexColor(color)) return false;
			updateGridAxis('horizontal', { color: color.toLowerCase() });
			return true;
		},
		setHorizontalGridOpacity(this: void, opacity: unknown, preview = false): boolean {
			if (!isValidOpacity(opacity)) return false;
			updateGridAxis('horizontal', { opacity }, preview);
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
			commit(defaults);
		},
		restore(this: void): void {
			if (restored) return;
			restored = true;
			state.set(loadChartAppearance(storage));
		}
	};
}
