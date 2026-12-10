import { isValidRsiLength } from '#lib/chart/rsi.ts';
import { get, writable } from 'svelte/store';
import {
	loadRsiPreferences,
	saveRsiPreferences,
	type StorageLike
} from '#lib/chart/preferences.ts';
import {
	DEFAULT_APPLIED_INDICATOR_SETTINGS,
	type AppliedIndicatorSettings
} from './appliedSettings';

export { isValidRsiLength } from '#lib/chart/rsi.ts';

// Bollinger ownership joins this module in the next migration slice.
type IndicatorSettings = Pick<AppliedIndicatorSettings, 'rsi'>;

/** Each page creates its own owner; construction is safe during server rendering. */
export function createIndicatorSettings(storage?: StorageLike | null) {
	const state = writable<IndicatorSettings>({ rsi: { ...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi } });
	let restored = false;
	return {
		subscribe: state.subscribe,
		toggleRsi(this: void): void {
			const previous = get(state).rsi;
			const rsi = { ...previous, enabled: !previous.enabled };
			state.set({ rsi });
			saveRsiPreferences(rsi, storage);
		},
		setRsiLength(this: void, length: unknown): boolean {
			if (!isValidRsiLength(length)) return false;
			const rsi = { ...get(state).rsi, length };
			state.set({ rsi });
			saveRsiPreferences(rsi, storage);
			return true;
		},
		restore(this: void): void {
			if (restored) return;
			restored = true;
			state.set({ rsi: loadRsiPreferences(storage) });
		}
	};
}
