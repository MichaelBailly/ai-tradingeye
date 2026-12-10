import { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/chart/bollinger.ts';
import { isValidRsiLength } from '#lib/chart/rsi.ts';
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
	type AppliedIndicatorSettings
} from './appliedSettings';

export { isValidRsiLength } from '#lib/chart/rsi.ts';

export { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/chart/bollinger.ts';

/** Each page creates its own owner; construction is safe during server rendering. */
export function createIndicatorSettings(storage?: StorageLike | null) {
	const state = writable<AppliedIndicatorSettings>({
		rsi: { ...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi },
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
		restore(this: void): void {
			if (restored) return;
			restored = true;
			state.set({ rsi: loadRsiPreferences(storage), bollinger: loadBollingerPreferences(storage) });
		}
	};
}
