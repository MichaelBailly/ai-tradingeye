import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { createIndicatorSettings } from './settings';
import {
	BOLLINGER_STORAGE_KEY,
	RSI_STORAGE_KEY,
	type StorageLike
} from '#lib/chart/preferences.ts';

function memoryStorage(
	initial: string | null = null,
	bollinger: string | null = null
): StorageLike {
	const records = new Map<string, string>();
	if (bollinger !== null) records.set(BOLLINGER_STORAGE_KEY, bollinger);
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
		expect(get(settings)).toMatchObject({ rsi: { enabled: false, length: 14 } });
		expect(storage.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":true,"length":28}');
	});
	it('restores preferences once, without rewriting the remembered record', () => {
		const storage = memoryStorage('{"enabled":true,"length":28}');
		const settings = createIndicatorSettings(storage);
		settings.restore();
		expect(get(settings)).toMatchObject({ rsi: { enabled: true, length: 28 } });
		storage.setItem(RSI_STORAGE_KEY, '{"enabled":false,"length":7}');
		settings.restore();
		expect(get(settings)).toMatchObject({ rsi: { enabled: true, length: 28 } });
		expect(storage.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":false,"length":7}');
	});

	it.each([1, 28, 500])(
		'immediately applies and remembers valid RSI length %s while hidden',
		(length) => {
			const storage = memoryStorage();
			const settings = createIndicatorSettings(storage);
			settings.restore();
			expect(settings.setRsiLength(length)).toBe(true);
			expect(get(settings)).toMatchObject({ rsi: { enabled: false, length } });
			expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
				enabled: false,
				length
			});
		}
	);

	it.each([0, 501, 1.5, -1, NaN, Infinity, '28', '', null, undefined, {}])(
		'rejects bypassed invalid RSI commands (%s) without altering state or preferences',
		(invalid) => {
			const storage = memoryStorage('{"enabled":true,"length":28}');
			const settings = createIndicatorSettings(storage);
			settings.restore();
			expect(settings.setRsiLength(invalid)).toBe(false);
			expect(get(settings)).toMatchObject({ rsi: { enabled: true, length: 28 } });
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
		expect(get(settings)).toMatchObject({ rsi: { enabled: true, length: 7 } });
		settings.toggleRsi();
		expect(get(settings)).toMatchObject({ rsi: { enabled: false, length: 7 } });
		expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
			enabled: false,
			length: 7
		});
		settings.toggleRsi();
		expect(get(settings)).toMatchObject({ rsi: { enabled: true, length: 7 } });
		expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
			enabled: true,
			length: 7
		});
		expect(get(other)).toMatchObject({ rsi: { enabled: false, length: 14 } });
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
		expect(get(settings)).toMatchObject({ rsi: { enabled, length } });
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
			expect(get(settings).rsi).toMatchObject(
				failure === 'writes throw' ? { enabled: true, length: 28 } : { enabled: false, length: 14 }
			);
			expect(settings.setRsiLength(7)).toBe(true);
			settings.toggleRsi();
			expect(get(settings).rsi).toMatchObject({ enabled: failure !== 'writes throw', length: 7 });
			settings.toggleRsi();
			expect(get(settings).rsi).toMatchObject({ enabled: failure === 'writes throw', length: 7 });
			if (failure === 'reads throw') {
				expect(JSON.parse(remembered.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
					enabled: false,
					length: 7
				});
			} else expect(remembered.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":true,"length":28}');
		}
	);
});

describe('shared Indicator settings', () => {
	it('starts with one coherent default snapshot and applies Bollinger edits independently', () => {
		const storage = memoryStorage();
		const settings = createIndicatorSettings(storage);
		expect(get(settings)).toMatchObject({
			rsi: { enabled: false, length: 14 },
			bollinger: { enabled: false, length: 20, multiplier: 2 }
		});
		settings.restore();
		settings.setRsiLength(7);
		settings.toggleRsi();
		expect(settings.setBollingerLength(2)).toBe(true);
		expect(settings.setBollingerMultiplier(1.5)).toBe(true);
		expect(get(settings)).toMatchObject({
			rsi: { enabled: true, length: 7 },
			bollinger: { enabled: false, length: 2, multiplier: 1.5 }
		});
		settings.toggleBollinger();
		settings.toggleBollinger();
		expect(get(settings)).toMatchObject({
			rsi: { enabled: true, length: 7 },
			bollinger: { enabled: false, length: 2, multiplier: 1.5 }
		});
		expect(JSON.parse(storage.getItem(BOLLINGER_STORAGE_KEY)!)).toEqual({
			enabled: false,
			length: 2,
			multiplier: 1.5
		});
		expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
			enabled: true,
			length: 7
		});
	});
});

describe('Bollinger settings commands and restoration', () => {
	it.each([2, 28, 500])('accepts length %s and preserves multiplier and RSI', (length) => {
		const storage = memoryStorage(null, '{"enabled":true,"length":20,"multiplier":3.1}');
		const settings = createIndicatorSettings(storage);
		settings.restore();
		expect(settings.setBollingerLength(length)).toBe(true);
		expect(get(settings)).toMatchObject({
			rsi: { enabled: false, length: 14 },
			bollinger: { enabled: true, length, multiplier: 3.1 }
		});
		expect(JSON.parse(storage.getItem(BOLLINGER_STORAGE_KEY)!)).toEqual({
			enabled: true,
			length,
			multiplier: 3.1
		});
	});
	it.each([0.1, 0.3, 3.1, 10])('accepts multiplier %s while hidden', (multiplier) => {
		const storage = memoryStorage();
		const settings = createIndicatorSettings(storage);
		expect(settings.setBollingerMultiplier(multiplier)).toBe(true);
		expect(get(settings).bollinger).toEqual({ enabled: false, length: 20, multiplier });
		expect(JSON.parse(storage.getItem(BOLLINGER_STORAGE_KEY)!)).toEqual({
			enabled: false,
			length: 20,
			multiplier
		});
	});
	it.each([1, 501, 2.5, -1, NaN, Infinity, '28', '', null, undefined, {}])(
		'rejects invalid length %s without changing either Indicator or storage',
		(value) => {
			const storage = memoryStorage(
				'{"enabled":true,"length":7}',
				'{"enabled":true,"length":28,"multiplier":1.5}'
			);
			const settings = createIndicatorSettings(storage);
			settings.restore();
			const before = get(settings);
			expect(settings.setBollingerLength(value)).toBe(false);
			expect(get(settings)).toEqual(before);
			expect(storage.getItem(BOLLINGER_STORAGE_KEY)).toBe(
				'{"enabled":true,"length":28,"multiplier":1.5}'
			);
			expect(storage.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":true,"length":7}');
		}
	);
	it.each([0, 0.09, 10.1, 1.25, -1, NaN, Infinity, '2', '', null, undefined, {}])(
		'rejects invalid multiplier %s without changing either Indicator or storage',
		(value) => {
			const storage = memoryStorage(
				'{"enabled":true,"length":7}',
				'{"enabled":true,"length":28,"multiplier":1.5}'
			);
			const settings = createIndicatorSettings(storage);
			settings.restore();
			const before = get(settings);
			expect(settings.setBollingerMultiplier(value)).toBe(false);
			expect(get(settings)).toEqual(before);
			expect(storage.getItem(BOLLINGER_STORAGE_KEY)).toBe(
				'{"enabled":true,"length":28,"multiplier":1.5}'
			);
			expect(storage.getItem(RSI_STORAGE_KEY)).toBe('{"enabled":true,"length":7}');
		}
	);
	it.each([
		[null, false, 20, 2],
		['{broken', false, 20, 2],
		['null', false, 20, 2],
		['true', false, 20, 2],
		['42', false, 20, 2],
		['"text"', false, 20, 2],
		['[]', false, 20, 2],
		['[{"enabled":true,"length":28,"multiplier":1.5}]', false, 20, 2],
		['{}', false, 20, 2],
		['{"enabled":true}', true, 20, 2],
		['{"length":28}', false, 28, 2],
		['{"multiplier":1.5}', false, 20, 1.5],
		['{"enabled":true,"length":501,"multiplier":1.5}', true, 20, 1.5],
		['{"enabled":"yes","length":28,"multiplier":1.25}', false, 28, 2],
		['{"enabled":true,"length":2,"multiplier":0.1}', true, 2, 0.1],
		['{"enabled":false,"length":500,"multiplier":10}', false, 500, 10]
	] as const)(
		'restores valid fields independently from %s exactly once',
		(stored, enabled, length, multiplier) => {
			const storage = memoryStorage('{"enabled":true,"length":7}', stored);
			const settings = createIndicatorSettings(storage);
			settings.restore();
			expect(get(settings)).toMatchObject({
				rsi: { enabled: true, length: 7 },
				bollinger: { enabled, length, multiplier }
			});
			expect(storage.getItem(BOLLINGER_STORAGE_KEY)).toBe(stored);
			storage.setItem(BOLLINGER_STORAGE_KEY, '{"enabled":true,"length":2,"multiplier":3}');
			settings.restore();
			expect(get(settings).bollinger).toEqual({ enabled, length, multiplier });
		}
	);
	it.each(['unavailable', 'reads throw', 'writes throw'] as const)(
		'keeps both Indicators independent when storage %s',
		(failure) => {
			const remembered = memoryStorage(null, '{"enabled":true,"length":28,"multiplier":3}');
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
			expect(get(settings).bollinger).toEqual(
				failure === 'writes throw'
					? { enabled: true, length: 28, multiplier: 3 }
					: { enabled: false, length: 20, multiplier: 2 }
			);
			settings.setBollingerLength(2);
			settings.setBollingerMultiplier(1.5);
			settings.toggleBollinger();
			settings.setRsiLength(7);
			settings.toggleRsi();
			expect(get(settings)).toMatchObject({
				rsi: { enabled: true, length: 7 },
				bollinger: { enabled: failure !== 'writes throw', length: 2, multiplier: 1.5 }
			});
			settings.toggleBollinger();
			expect(get(settings).bollinger).toEqual({
				enabled: failure === 'writes throw',
				length: 2,
				multiplier: 1.5
			});
			expect(remembered.getItem(BOLLINGER_STORAGE_KEY)).toBe(
				failure === 'reads throw'
					? '{"enabled":false,"length":2,"multiplier":1.5}'
					: '{"enabled":true,"length":28,"multiplier":3}'
			);
		}
	);
});

it('keeps RSI opacity previews out of stored transparency until release', () => {
	const storage = memoryStorage();
	const settings = createIndicatorSettings(storage);
	const shade = { color: '#123456', transparency: 97.4 };
	settings.setRsiAppearance('shade', shade, true);
	expect(get(settings).rsi.appearance?.shade).toEqual(shade);
	expect(storage.getItem(RSI_STORAGE_KEY)).toBeNull();
	settings.setRsiAppearance('shade', shade);
	expect(JSON.parse(storage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
		appearance: { shade }
	});
});
