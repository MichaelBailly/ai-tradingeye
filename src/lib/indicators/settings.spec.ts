import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { createIndicatorSettings } from './settings';
import { RSI_STORAGE_KEY, type StorageLike } from '#lib/chart/preferences.ts';

function memoryStorage(initial: string | null = null): StorageLike {
	const records = new Map<string, string>();
	if (initial !== null) records.set(RSI_STORAGE_KEY, initial);
	return {
		getItem: (key) => records.get(key) ?? null,
		setItem: (key, value) => {
			records.set(key, value);
		}
	};
}

describe('Indicator settings', () => {
	it('starts each instance hidden at length 14 before restoring remembered preferences', () => {
		const storage = memoryStorage('{"enabled":true,"length":28}');
		const settings = createIndicatorSettings(storage);
		expect(get(settings)).toEqual({ rsi: { enabled: false, length: 14 } });
		expect(storage.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":true,"length":28}');
	});
	it('restores preferences once, without rewriting the remembered record', () => {
		const storage = memoryStorage('{"enabled":true,"length":28}');
		const settings = createIndicatorSettings(storage);
		settings.restore();
		expect(get(settings)).toEqual({ rsi: { enabled: true, length: 28 } });
		storage.setItem(RSI_STORAGE_KEY, '{"enabled":false,"length":7}');
		settings.restore();
		expect(get(settings)).toEqual({ rsi: { enabled: true, length: 28 } });
		expect(storage.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":false,"length":7}');
	});

	it.each([1, 28, 500])(
		'immediately applies and remembers valid RSI length %s while hidden',
		(length) => {
			const storage = memoryStorage();
			const settings = createIndicatorSettings(storage);
			settings.restore();
			expect(settings.setRsiLength(length)).toBe(true);
			expect(get(settings)).toEqual({ rsi: { enabled: false, length } });
			expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toEqual({ enabled: false, length });
		}
	);

	it.each([0, 501, 1.5, -1, NaN, Infinity, '28', '', null, undefined, {}])(
		'rejects bypassed invalid RSI commands (%s) without altering state or preferences',
		(invalid) => {
			const storage = memoryStorage('{"enabled":true,"length":28}');
			const settings = createIndicatorSettings(storage);
			settings.restore();
			expect(settings.setRsiLength(invalid)).toBe(false);
			expect(get(settings)).toEqual({ rsi: { enabled: true, length: 28 } });
			expect(storage.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":true,"length":28}');
		}
	);

	it('retains the latest length across hide/show and keeps instances independent', () => {
		const storage = memoryStorage();
		const settings = createIndicatorSettings(storage);
		const other = createIndicatorSettings(storage);
		settings.restore();
		other.restore();
		settings.toggleRsi();
		settings.setRsiLength(7);
		expect(get(settings)).toEqual({ rsi: { enabled: true, length: 7 } });
		settings.toggleRsi();
		expect(get(settings)).toEqual({ rsi: { enabled: false, length: 7 } });
		expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toEqual({ enabled: false, length: 7 });
		settings.toggleRsi();
		expect(get(settings)).toEqual({ rsi: { enabled: true, length: 7 } });
		expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toEqual({ enabled: true, length: 7 });
		expect(get(other)).toEqual({ rsi: { enabled: false, length: 14 } });
	});

	it.each([
		[null, false, 14],
		['{broken', false, 14],
		['null', false, 14],
		['true', false, 14],
		['42', false, 14],
		['"text"', false, 14],
		['[]', false, 14],
		['[{"enabled":true,"length":28}]', false, 14],
		['{}', false, 14],
		['{"enabled":true}', true, 14],
		['{"length":28}', false, 28],
		['{"enabled":true,"length":501}', true, 14],
		['{"enabled":"yes","length":28}', false, 28],
		['{"enabled":true,"length":1.5}', true, 14],
		['{"enabled":false,"length":"28"}', false, 14],
		['{"enabled":true,"length":1}', true, 1],
		['{"enabled":false,"length":500}', false, 500]
	] as const)('restores independent valid fields from %s', (stored, enabled, length) => {
		const storage = memoryStorage(stored);
		const settings = createIndicatorSettings(storage);
		settings.restore();
		expect(get(settings)).toEqual({ rsi: { enabled, length } });
		expect(storage.getItem(RSI_STORAGE_KEY)).toBe(stored);
	});

	it.each(['unavailable', 'reads throw', 'writes throw'] as const)(
		'keeps session settings working when storage is %s',
		(failure) => {
			const remembered = memoryStorage('{"enabled":true,"length":28}');
			const storage =
				failure === 'unavailable'
					? null
					: {
							getItem: (key: string) => {
								if (failure === 'reads throw') throw new Error('blocked read');
								return remembered.getItem(key);
							},
							setItem: (key: string, value: string) => {
								if (failure === 'writes throw') throw new Error('blocked write');
								remembered.setItem(key, value);
							}
						};
			const settings = createIndicatorSettings(storage);
			settings.restore();
			expect(get(settings).rsi).toEqual(
				failure === 'writes throw' ? { enabled: true, length: 28 } : { enabled: false, length: 14 }
			);
			expect(settings.setRsiLength(7)).toBe(true);
			settings.toggleRsi();
			expect(get(settings).rsi).toEqual({ enabled: failure !== 'writes throw', length: 7 });
			settings.toggleRsi();
			expect(get(settings).rsi).toEqual({ enabled: failure === 'writes throw', length: 7 });
			expect(remembered.getItem(RSI_STORAGE_KEY)).toBe(
				failure === 'reads throw' ? '{"enabled":false,"length":7}' : '{"enabled":true,"length":28}'
			);
		}
	);
});
