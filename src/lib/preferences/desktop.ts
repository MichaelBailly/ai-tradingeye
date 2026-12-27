import { DEFAULT_MAGNET_MODE } from '#lib/chart/magnet.ts';
import { writable, type Readable } from 'svelte/store';
import { DEFAULT_CHART_APPEARANCE } from '#lib/chart/appearance.ts';
import { DEFAULT_RSI_THRESHOLDS } from '#lib/chart/rsi.ts';
import { DEFAULT_RSI_PANE_HEIGHT } from '#lib/chart/rsiPaneHeight.ts';
import { normalizeRsiAppearance } from '#lib/indicators/appearance.ts';
import {
	DEFAULT_APPLIED_INDICATOR_SETTINGS,
	DEFAULT_RSI_PATTERN_SETTINGS
} from '#lib/indicators/appliedSettings.ts';
import {
	loadPreferences as defaultLoadPreferences,
	savePreferences as defaultSavePreferences
} from '#lib/ipc/client.ts';
import { normalizeIpcError } from '#lib/ipc/client.ts';
import type { DesktopPreferences, LoadPreferencesResult } from '#lib/ipc/types.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_HORIZONTAL_LINE_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE
} from '#lib/types/drawings.ts';
import { DEFAULT_INSTRUMENT, DEFAULT_TIMEFRAME } from '#lib/types/market.ts';

export const DEFAULT_PREFERENCES_SAVE_DEBOUNCE_MS = 150;

export const DEFAULT_DESKTOP_PREFERENCES: DesktopPreferences = {
	appSkin: { nightDrive: false, animateEffects: null },
	lockAllDrawings: false,
	magnetMode: { ...DEFAULT_MAGNET_MODE },
	instrument: DEFAULT_INSTRUMENT,
	timeframe: DEFAULT_TIMEFRAME,
	chartAppearance: structuredClone(DEFAULT_CHART_APPEARANCE),
	indicatorPreferences: {
		rsi: {
			enabled: DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi.enabled,
			length: DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi.length,
			swingStrength: DEFAULT_RSI_PATTERN_SETTINGS.swingStrength,
			maxPatternSpan: DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan,
			divergenceEnabled: DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled,
			failureSwingsEnabled: DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled,
			thresholds: { ...DEFAULT_RSI_THRESHOLDS },
			appearance: normalizeRsiAppearance(undefined)
		},
		bollinger: { ...DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger }
	},
	rsiPaneHeight: DEFAULT_RSI_PANE_HEIGHT,
	priceScale: {
		autoFit: true,
		mode: 'linear'
	},
	timezone: 'local',
	drawingDefaults: {
		rectangle: { ...DEFAULT_RECTANGLE_STYLE },
		fibonacciRetracement: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE),
		ray: { ...DEFAULT_RAY_STYLE },
		horizontalLine: { ...DEFAULT_HORIZONTAL_LINE_STYLE }
	}
};

export function cloneDesktopPreferences(prefs: DesktopPreferences): DesktopPreferences {
	return JSON.parse(JSON.stringify(prefs)) as DesktopPreferences;
}

export interface DesktopPreferencesState {
	status: 'loading' | 'ready';
	preferences: DesktopPreferences;
	loadWarning: string | null;
	saveError: string | null;
	saving: boolean;
	hasPendingSave: boolean;
}

export interface DesktopPreferencesManagerOptions {
	load?: () => Promise<LoadPreferencesResult>;
	save?: (preferences: DesktopPreferences) => Promise<void>;
	debounceMs?: number;
}

export interface DesktopPreferencesManager extends Readable<DesktopPreferencesState> {
	load(): Promise<DesktopPreferences>;
	update(updater: (current: DesktopPreferences) => DesktopPreferences): void;
	retrySave(): Promise<boolean>;
	flush(): Promise<boolean>;
	dismissLoadWarning(): void;
	dispose(): void;
}

export function createDesktopPreferencesManager(
	options: DesktopPreferencesManagerOptions = {}
): DesktopPreferencesManager {
	const loadFn = options.load ?? defaultLoadPreferences;
	const saveFn = options.save ?? defaultSavePreferences;
	const debounceMs = options.debounceMs ?? DEFAULT_PREFERENCES_SAVE_DEBOUNCE_MS;

	let state: DesktopPreferencesState = {
		status: 'loading',
		preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
		loadWarning: null,
		saveError: null,
		saving: false,
		hasPendingSave: false
	};

	const store = writable<DesktopPreferencesState>(state);

	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	let dirty = false;
	let inFlight: Promise<boolean> | null = null;
	let disposed = false;

	function publish(patch: Partial<DesktopPreferencesState>): void {
		state = { ...state, ...patch };
		store.set(state);
	}

	function clearDebounce(): void {
		if (debounceTimer !== null) {
			clearTimeout(debounceTimer);
			debounceTimer = null;
		}
	}

	function scheduleSave(): void {
		if (disposed) return;
		if (inFlight) {
			// The active drain loop will pick up the latest snapshot once the current save finishes.
			return;
		}
		clearDebounce();
		if (debounceMs <= 0) {
			debounceTimer = setTimeout(() => {
				debounceTimer = null;
				void startDrain();
			}, 0);
			return;
		}
		debounceTimer = setTimeout(() => {
			debounceTimer = null;
			void startDrain();
		}, debounceMs);
	}

	function startDrain(): Promise<boolean> {
		if (inFlight) return inFlight;

		const run = (async (): Promise<boolean> => {
			while (dirty) {
				dirty = false;
				const snapshot = cloneDesktopPreferences(state.preferences);
				publish({ saving: true, hasPendingSave: true });
				try {
					await saveFn(snapshot);
					publish({
						saveError: null,
						loadWarning: null,
						saving: dirty,
						hasPendingSave: dirty
					});
				} catch (error) {
					const normalized = normalizeIpcError(error);
					// Retain in-memory preferences and mark dirty so Retry persists the latest snapshot.
					dirty = true;
					publish({
						saveError: normalized.message,
						saving: false,
						hasPendingSave: true
					});
					return false;
				}
			}
			publish({ saving: false, hasPendingSave: false });
			return true;
		})();

		inFlight = run;
		void run.finally(() => {
			if (inFlight === run) {
				inFlight = null;
			}
		});
		return run;
	}

	return {
		subscribe: store.subscribe,

		async load(): Promise<DesktopPreferences> {
			try {
				const result = await loadFn();
				const restored = cloneDesktopPreferences(result.preferences);
				publish({
					status: 'ready',
					preferences: restored,
					loadWarning: result.warning,
					saveError: null,
					saving: false,
					hasPendingSave: false
				});
				return restored;
			} catch (error) {
				const normalized = normalizeIpcError(error);
				if (normalized.code === 'storage_failure') throw error;
				const defaults = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
				publish({
					status: 'ready',
					preferences: defaults,
					loadWarning: normalized.message,
					saveError: null,
					saving: false,
					hasPendingSave: false
				});
				return defaults;
			}
		},

		update(updater: (current: DesktopPreferences) => DesktopPreferences): void {
			const next = updater(state.preferences);
			if (state.loadWarning !== null) {
				// Preserve the unreadable or unsupported file on disk until explicit user recovery.
				publish({ preferences: next });
				return;
			}
			dirty = true;
			publish({
				preferences: next,
				hasPendingSave: true
			});
			scheduleSave();
		},

		async retrySave(): Promise<boolean> {
			clearDebounce();
			dirty = true;
			publish({ hasPendingSave: true });
			return startDrain();
		},

		async flush(): Promise<boolean> {
			clearDebounce();
			if (inFlight) {
				const ok = await inFlight;
				if (!ok || !dirty) return ok;
			}
			if (!dirty) return state.saveError === null;
			return startDrain();
		},

		dismissLoadWarning(): void {
			if (state.loadWarning === null) return;
			publish({ loadWarning: null });
		},

		dispose(): void {
			disposed = true;
			clearDebounce();
		}
	};
}
