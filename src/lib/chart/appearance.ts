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

export const DEFAULT_CHART_APPEARANCE: ChartAppearance = {
	background: DEFAULT_BACKGROUND_APPEARANCE,
	grid: DEFAULT_GRID_APPEARANCE
};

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

/** Restore each section and field independently so malformed values do not wipe valid ones. */
export function normalizeChartAppearance(value: unknown): ChartAppearance {
	const candidate = asRecord(value);
	return {
		background: normalizeBackgroundAppearance(candidate.background),
		grid: normalizeGridAppearance(candidate.grid)
	};
}

function hexOpacityToRgba(hex: string, opacityPercent: number): string {
	const r = Number.parseInt(hex.slice(1, 3), 16);
	const g = Number.parseInt(hex.slice(3, 5), 16);
	const b = Number.parseInt(hex.slice(5, 7), 16);
	const alpha = Number((opacityPercent / 100).toFixed(4));
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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

	function updateGrid(patch: Partial<GridAppearance>): void {
		const previous = get(state);
		const next: ChartAppearance = {
			...previous,
			grid: { ...previous.grid, ...patch }
		};
		state.set(next);
		saveChartAppearance(next, storage);
	}

	function updateGridAxis(
		axis: 'vertical' | 'horizontal',
		patch: Partial<GridAxisAppearance>
	): void {
		const previous = get(state);
		updateGrid({ [axis]: { ...previous.grid[axis], ...patch } });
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
		setVerticalGridOpacity(this: void, opacity: unknown): boolean {
			if (!isValidOpacity(opacity)) return false;
			updateGridAxis('vertical', { opacity });
			return true;
		},
		setHorizontalGridColor(this: void, color: unknown): boolean {
			if (!isValidHexColor(color)) return false;
			updateGridAxis('horizontal', { color: color.toLowerCase() });
			return true;
		},
		setHorizontalGridOpacity(this: void, opacity: unknown): boolean {
			if (!isValidOpacity(opacity)) return false;
			updateGridAxis('horizontal', { opacity });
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
