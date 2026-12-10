import { isValidSwingStrength, isValidRsiPatternSpan } from '#lib/chart/rsiPatterns.ts';
import {
	isValidElementAppearance,
	normalizeRsiAppearance,
	RSI_APPEARANCE_ELEMENTS,
	type RsiAppearance
} from './appearance';
import { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/chart/bollinger.ts';
import { isValidRsiLength, isValidRsiThresholds } from '#lib/chart/rsi.ts';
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

/** Each page creates its own owner; construction is safe during server rendering. */
export function createIndicatorSettings(storage?: StorageLike | null) {
	const state = writable<AppliedIndicatorSettings>({
		rsi: {
			...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi,
			appearance: normalizeRsiAppearance(undefined)
		},
		bollinger: { ...DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger }
	});
	let restored = false;
	return {
		subscribe: state.subscribe,
		toggleRsi(this: void): void {
			const previous = get(state).rsi;
			const rsi = { ...previous, enabled: !previous.enabled };
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
		},
		setRsiLength(this: void, length: unknown): boolean {
			if (!isValidRsiLength(length)) return false;
			const rsi = { ...get(state).rsi, length };
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
			return true;
		},
		setRsiSwingStrength(this: void, swingStrength: unknown): boolean {
			if (!isValidSwingStrength(swingStrength)) return false;
			const rsi = { ...get(state).rsi, swingStrength };
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
			return true;
		},
		setRsiThresholds(this: void, value: unknown): boolean {
			if (!isValidRsiThresholds(value)) return false;
			const rsi = { ...get(state).rsi, thresholds: { ...value } };
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
			return true;
		},
		setRsiMaxPatternSpan(this: void, maxPatternSpan: unknown): boolean {
			if (!isValidRsiPatternSpan(maxPatternSpan)) return false;
			const rsi = { ...get(state).rsi, maxPatternSpan };
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
			return true;
		},
		toggleRsiDivergence(this: void): void {
			const previous = get(state).rsi;
			const rsi = {
				...previous,
				divergenceEnabled: !(
					previous.divergenceEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled
				)
			};
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
		},
		toggleRsiFailureSwings(this: void): void {
			const previous = get(state).rsi;
			const rsi = {
				...previous,
				failureSwingsEnabled: !(
					previous.failureSwingsEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled
				)
			};
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
		},
		setRsiAppearance(this: void, element: keyof RsiAppearance, value: unknown): boolean {
			if (!RSI_APPEARANCE_ELEMENTS.includes(element) || !isValidElementAppearance(value))
				return false;
			const previous = get(state).rsi;
			const appearance = {
				...normalizeRsiAppearance(previous.appearance),
				[element]: { color: value.color.toLowerCase(), transparency: value.transparency }
			};
			const rsi = { ...previous, appearance };
			state.update((previous) => ({ ...previous, rsi }));
			saveRsiPreferences(rsi, storage);
			return true;
		},
		resetRsi(this: void): void {
			const previous = get(state).rsi;
			const rsi = {
				...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi,
				enabled: previous.enabled,
				thresholds: DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi.thresholds
					? { ...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi.thresholds }
					: undefined,
				appearance: normalizeRsiAppearance(undefined)
			};
			state.update((current) => ({ ...current, rsi }));
			saveRsiPreferences(rsi, storage);
		},
		toggleBollinger(this: void): void {
			const previous = get(state).bollinger;
			const bollinger = { ...previous, enabled: !previous.enabled };
			state.update((previous) => ({ ...previous, bollinger }));
			saveBollingerPreferences(bollinger, storage);
		},
		setBollingerLength(this: void, length: unknown): boolean {
			if (!isValidBollingerLength(length)) return false;
			const bollinger = { ...get(state).bollinger, length };
			state.update((previous) => ({ ...previous, bollinger }));
			saveBollingerPreferences(bollinger, storage);
			return true;
		},
		setBollingerMultiplier(this: void, multiplier: unknown): boolean {
			if (!isValidBollingerMultiplier(multiplier)) return false;
			const bollinger = { ...get(state).bollinger, multiplier };
			state.update((previous) => ({ ...previous, bollinger }));
			saveBollingerPreferences(bollinger, storage);
			return true;
		},
		resetBollinger(this: void): void {
			const previous = get(state).bollinger;
			const bollinger = {
				...DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger,
				enabled: previous.enabled
			};
			state.update((current) => ({ ...current, bollinger }));
			saveBollingerPreferences(bollinger, storage);
		},
		restore(this: void): void {
			if (restored) return;
			restored = true;
			state.set({ rsi: loadRsiPreferences(storage), bollinger: loadBollingerPreferences(storage) });
		}
	};
}
