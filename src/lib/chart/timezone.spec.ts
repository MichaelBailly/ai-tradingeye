import { describe, expect, it } from 'vitest';
import {
	formatCrosshairTime,
	formatTimeScaleTick,
	loadTimezonePreference,
	saveTimezonePreference,
	TIMEZONE_STORAGE_KEY
} from './timezone';

function createMemoryStorage(
	initial: Record<string, string> = {}
): Pick<Storage, 'getItem' | 'setItem'> {
	const store = new Map<string, string>(Object.entries(initial));
	return {
		getItem: (key) => store.get(key) ?? null,
		setItem: (key, value) => {
			store.set(key, value);
		}
	};
}

describe('timezone formatting and persistence', () => {
	// 2024-01-15T00:00:00Z
	const JAN_15_MIDNIGHT_UTC = 1705276800;
	// 2024-01-15T14:30:00Z
	const JAN_15_1430_UTC = 1705329000;

	it('formats crosshair timestamps in UTC and in a non-UTC local offset without altering the UTC epoch', () => {
		expect(formatCrosshairTime(JAN_15_MIDNIGHT_UTC, 'utc', '1D')).toBe('15 Jan 2024 00:00 UTC');
		// UTC-5 (-300 min): 2024-01-15 00:00 UTC -> 2024-01-14 19:00
		expect(formatCrosshairTime(JAN_15_MIDNIGHT_UTC, 'local', '1D', -300)).toBe('14 Jan 2024 19:00');
		// UTC+2 (+120 min): 2024-01-15 14:30 UTC -> 2024-01-15 16:30
		expect(formatCrosshairTime(JAN_15_1430_UTC, 'local', '1H', 120)).toBe('15 Jan 2024 16:30');
	});

	it('formats Time Scale tick labels in UTC vs local offset for daily and intraday Timeframes', () => {
		expect(formatTimeScaleTick(JAN_15_MIDNIGHT_UTC, 'utc', '1D')).toBe('15 Jan');
		// UTC-5 shifts midnight UTC into previous calendar day (14 Jan)
		expect(formatTimeScaleTick(JAN_15_MIDNIGHT_UTC, 'local', '1D', undefined, -300)).toBe('14 Jan');

		// Intraday 1H shows HH:mm when on the same day as previous tick
		expect(formatTimeScaleTick(JAN_15_1430_UTC, 'utc', '1H', JAN_15_MIDNIGHT_UTC)).toBe('14:30');
		expect(formatTimeScaleTick(JAN_15_1430_UTC, 'local', '1H', JAN_15_MIDNIGHT_UTC, 120)).toBe(
			'16:30'
		);
	});

	it('defaults timezone preference to local and persists changes to storage', () => {
		const storage = createMemoryStorage();
		expect(loadTimezonePreference(storage)).toBe('local');

		saveTimezonePreference('utc', storage);
		expect(storage.getItem(TIMEZONE_STORAGE_KEY)).toBe('utc');
		expect(loadTimezonePreference(storage)).toBe('utc');

		saveTimezonePreference('local', storage);
		expect(loadTimezonePreference(storage)).toBe('local');
	});

	it('falls back to local when storage contains an invalid value', () => {
		const storage = createMemoryStorage({ [TIMEZONE_STORAGE_KEY]: 'mars' });
		expect(loadTimezonePreference(storage)).toBe('local');
	});
});
