import { isValidSwingStrength, isValidRsiPatternSpan } from '#lib/chart/rsiPatterns.ts';
import {
	isValidElementAppearance,
	normalizeRsiAppearance,
	RSI_APPEARANCE_ELEMENTS,
	type RsiAppearance
} from './appearance';
import { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/chart/bollinger.ts';
import { DEFAULT_RSI_THRESHOLDS, isValidRsiLength, isValidRsiThresholds } from '#lib/chart/rsi.ts';
import type { IndicatorPreferences } from '#lib/ipc/types.ts';
import { get, writable } from 'svelte/store';
import {
	loadRsiPreferences,
	loadBollingerPreferences,
	saveBollingerPreferences,
	saveRsiPreferences,
	type StorageLike
} from '#lib/chart/preferences.ts';
import {
	DEFAULT_APPLIED_INDICATOR_SETTINGS,
	DEFAULT_RSI_PATTERN_SETTINGS,
	type AppliedIndicatorSettings
} from './appliedSettings';

export { isValidRsiLength } from '#lib/chart/rsi.ts';

export { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/chart/bollinger.ts';

export interface IndicatorSettingsOptions {
	initial?: IndicatorPreferences;
	onChange?: (preferences: IndicatorPreferences) => void;
}

function toIndicatorPreferences(settings: AppliedIndicatorSettings): IndicatorPreferences {
	return {
		rsi: {
			enabled: settings.rsi.enabled,
			length: settings.rsi.length,
			swingStrength: settings.rsi.swingStrength ?? DEFAULT_RSI_PATTERN_SETTINGS.swingStrength,
			maxPatternSpan: settings.rsi.maxPatternSpan ?? DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan,
			divergenceEnabled:
				settings.rsi.divergenceEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled,
			failureSwingsEnabled:
				settings.rsi.failureSwingsEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled,
			thresholds: settings.rsi.thresholds
				? { ...settings.rsi.thresholds }
				: { ...DEFAULT_RSI_THRESHOLDS },
			appearance: normalizeRsiAppearance(settings.rsi.appearance)
		},
		bollinger: { ...settings.bollinger }
	};
}

/** Each page creates its own owner; construction is safe during server rendering. */
export function createIndicatorSettings(
	storage?: StorageLike | null,
	options?: IndicatorSettingsOptions
) {
	const initialState: AppliedIndicatorSettings = options?.initial
		? toIndicatorPreferences(options.initial)
		: {
				rsi: {
					...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi,
					appearance: normalizeRsiAppearance(undefined)
				},
				bollinger: { ...DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger }
			};
	const state = writable<AppliedIndicatorSettings>(initialState);
	let restored = options?.initial !== undefined;

	function commitRsi(rsi: AppliedIndicatorSettings['rsi']): void {
		const next: AppliedIndicatorSettings = { ...get(state), rsi };
		state.set(next);
		saveRsiPreferences(rsi, storage);
		options?.onChange?.(toIndicatorPreferences(next));
	}

	function commitBollinger(bollinger: AppliedIndicatorSettings['bollinger']): void {
		const next: AppliedIndicatorSettings = { ...get(state), bollinger };
		state.set(next);
		saveBollingerPreferences(bollinger, storage);
		options?.onChange?.(toIndicatorPreferences(next));
	}

	return {
		subscribe: state.subscribe,
		toggleRsi(this: void): void {
			const previous = get(state).rsi;
			commitRsi({ ...previous, enabled: !previous.enabled });
		},
		setRsiLength(this: void, length: unknown): boolean {
			if (!isValidRsiLength(length)) return false;
			commitRsi({ ...get(state).rsi, length });
			return true;
		},
		setRsiSwingStrength(this: void, swingStrength: unknown): boolean {
			if (!isValidSwingStrength(swingStrength)) return false;
			commitRsi({ ...get(state).rsi, swingStrength });
			return true;
		},
		setRsiThresholds(this: void, value: unknown): boolean {
			if (!isValidRsiThresholds(value)) return false;
			commitRsi({ ...get(state).rsi, thresholds: { ...value } });
			return true;
		},
		setRsiMaxPatternSpan(this: void, maxPatternSpan: unknown): boolean {
			if (!isValidRsiPatternSpan(maxPatternSpan)) return false;
			commitRsi({ ...get(state).rsi, maxPatternSpan });
			return true;
		},
		toggleRsiDivergence(this: void): void {
			const previous = get(state).rsi;
			commitRsi({
				...previous,
				divergenceEnabled: !(
					previous.divergenceEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled
				)
			});
		},
		toggleRsiFailureSwings(this: void): void {
			const previous = get(state).rsi;
			commitRsi({
				...previous,
				failureSwingsEnabled: !(
					previous.failureSwingsEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled
				)
			});
		},
		setRsiAppearance(
			this: void,
			element: keyof RsiAppearance,
			value: unknown,
			preview = false
		): boolean {
			if (!RSI_APPEARANCE_ELEMENTS.includes(element) || !isValidElementAppearance(value))
				return false;
			const previous = get(state).rsi;
			const appearance = {
				...normalizeRsiAppearance(previous.appearance),
				[element]: { color: value.color.toLowerCase(), transparency: value.transparency }
			};
			if (preview) state.set({ ...get(state), rsi: { ...previous, appearance } });
			else commitRsi({ ...previous, appearance });
			return true;
		},
		resetRsi(this: void): void {
			const previous = get(state).rsi;
			commitRsi({
				...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi,
				enabled: previous.enabled,
				thresholds: DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi.thresholds
					? { ...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi.thresholds }
					: undefined,
				appearance: normalizeRsiAppearance(undefined)
			});
		},
		toggleBollinger(this: void): void {
			const previous = get(state).bollinger;
			commitBollinger({ ...previous, enabled: !previous.enabled });
		},
		setBollingerLength(this: void, length: unknown): boolean {
			if (!isValidBollingerLength(length)) return false;
			commitBollinger({ ...get(state).bollinger, length });
			return true;
		},
		setBollingerMultiplier(this: void, multiplier: unknown): boolean {
			if (!isValidBollingerMultiplier(multiplier)) return false;
			commitBollinger({ ...get(state).bollinger, multiplier });
			return true;
		},
		resetBollinger(this: void): void {
			const previous = get(state).bollinger;
			commitBollinger({
				...DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger,
				enabled: previous.enabled
			});
		},
		restore(this: void): void {
			if (restored) return;
			restored = true;
			state.set({ rsi: loadRsiPreferences(storage), bollinger: loadBollingerPreferences(storage) });
		}
	};
}
