import { get } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopIpcError } from '#lib/ipc/client.ts';
import type { DesktopPreferences, LoadPreferencesResult } from '#lib/ipc/types.ts';
import {
	createDesktopPreferencesManager,
	DEFAULT_DESKTOP_PREFERENCES,
	cloneDesktopPreferences
} from './desktop.ts';

function createCustomPreferences(): DesktopPreferences {
	const prefs = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
	prefs.instrument = 'KRAKEN:ETH/USD';
	prefs.timeframe = '4H';
	prefs.timezone = 'utc';
	prefs.rsiPaneHeight = 0.35;
	prefs.priceScale = { autoFit: false, mode: 'log' };
	prefs.chartAppearance = {
		...prefs.chartAppearance,
		background: {
			...prefs.chartAppearance.background,
			mode: 'gradient',
			gradientTopColor: '#101420',
			gradientBottomColor: '#202636'
		}
	};
	prefs.indicatorPreferences = {
		rsi: {
			...prefs.indicatorPreferences.rsi,
			enabled: true,
			length: 21
		},
		bollinger: {
			enabled: true,
			length: 25,
			multiplier: 2.5
		}
	};
	prefs.drawingDefaults = {
		...prefs.drawingDefaults,
		rectangle: {
			...prefs.drawingDefaults.rectangle,
			borderColor: '#ff9800'
		}
	};
	return prefs;
}

describe('createDesktopPreferencesManager', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('loads preferences before ready, surfaces load warnings, and does not save on initial load', async () => {
		const loaded = createCustomPreferences();
		const load = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: loaded,
			warning: 'Saved preferences format version is not supported.'
		});
		const save = vi.fn<(prefs: DesktopPreferences) => Promise<void>>().mockResolvedValue();

		const manager = createDesktopPreferencesManager({ load, save, debounceMs: 50 });

		expect(get(manager).status).toBe('loading');
		const result = await manager.load();

		expect(result).toEqual(loaded);
		expect(get(manager)).toMatchObject({
			status: 'ready',
			preferences: loaded,
			loadWarning: 'Saved preferences format version is not supported.',
			saveError: null,
			saving: false,
			hasPendingSave: false
		});
		expect(save).not.toHaveBeenCalled();

		manager.dismissLoadWarning();
		expect(get(manager).loadWarning).toBeNull();
		expect(save).not.toHaveBeenCalled();
	});

	it('falls back to default preferences with a non-blocking warning for non-storage load errors', async () => {
		const load = vi
			.fn<() => Promise<LoadPreferencesResult>>()
			.mockRejectedValue(
				new DesktopIpcError('internal', 'Preferences could not be read from disk.')
			);
		const save = vi.fn<(prefs: DesktopPreferences) => Promise<void>>().mockResolvedValue();

		const manager = createDesktopPreferencesManager({ load, save });
		const result = await manager.load();

		expect(result).toEqual(DEFAULT_DESKTOP_PREFERENCES);
		expect(get(manager)).toMatchObject({
			status: 'ready',
			preferences: DEFAULT_DESKTOP_PREFERENCES,
			loadWarning: 'Preferences could not be read from disk.',
			saveError: null
		});
		expect(save).not.toHaveBeenCalled();
	});

	it('coalesces rapid updates within the debounce window into a single save_preferences call', async () => {
		vi.useFakeTimers();
		const load = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
			warning: null
		});
		const save = vi.fn<(prefs: DesktopPreferences) => Promise<void>>().mockResolvedValue();

		const manager = createDesktopPreferencesManager({ load, save, debounceMs: 100 });
		await manager.load();

		manager.update((current) => ({ ...current, timeframe: '4H' }));
		manager.update((current) => ({ ...current, timezone: 'utc' }));
		manager.update((current) => ({ ...current, rsiPaneHeight: 0.32 }));

		expect(get(manager).preferences).toMatchObject({
			timeframe: '4H',
			timezone: 'utc',
			rsiPaneHeight: 0.32
		});
		expect(get(manager).hasPendingSave).toBe(true);
		expect(save).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(100);

		expect(save).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				timeframe: '4H',
				timezone: 'utc',
				rsiPaneHeight: 0.32
			})
		);
		expect(get(manager).hasPendingSave).toBe(false);
		expect(get(manager).saving).toBe(false);
	});

	it('serializes saves so overlapping updates never issue concurrent save_preferences calls', async () => {
		let resolveFirst!: () => void;
		let resolveSecond!: () => void;
		const save = vi
			.fn<(prefs: DesktopPreferences) => Promise<void>>()
			.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveFirst = resolve;
					})
			)
			.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveSecond = resolve;
					})
			);
		const load = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
			warning: null
		});

		const manager = createDesktopPreferencesManager({ load, save, debounceMs: 0 });
		await manager.load();

		manager.update((current) => ({ ...current, timeframe: '4H' }));
		const flushPromise = manager.flush();

		expect(save).toHaveBeenCalledTimes(1);
		expect(save.mock.calls[0]?.[0].timeframe).toBe('4H');
		expect(get(manager).saving).toBe(true);

		// Two more updates arrive while the first save is still in flight
		manager.update((current) => ({ ...current, timeframe: '1W' }));
		manager.update((current) => ({ ...current, timezone: 'utc' }));

		// Still only one in-flight call
		expect(save).toHaveBeenCalledTimes(1);

		resolveFirst();
		await vi.waitFor(() => {
			expect(save).toHaveBeenCalledTimes(2);
		});
		expect(save.mock.calls[1]?.[0]).toMatchObject({
			timeframe: '1W',
			timezone: 'utc'
		});

		resolveSecond();
		await expect(flushPromise).resolves.toBe(true);
		expect(get(manager).saving).toBe(false);
		expect(get(manager).hasPendingSave).toBe(false);
	});

	it('retains in-memory values on save failure, shows a persistent error, and recovers on retrySave', async () => {
		const load = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
			warning: null
		});
		const save = vi
			.fn<(prefs: DesktopPreferences) => Promise<void>>()
			.mockRejectedValueOnce(new DesktopIpcError('storage_failure', 'Disk full'))
			.mockResolvedValueOnce();

		const manager = createDesktopPreferencesManager({ load, save, debounceMs: 0 });
		await manager.load();

		manager.update((current) => ({
			...current,
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1W'
		}));

		await expect(manager.flush()).resolves.toBe(false);

		expect(get(manager)).toMatchObject({
			preferences: expect.objectContaining({
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '1W'
			}),
			saveError: 'Disk full',
			loadWarning: null,
			saving: false,
			hasPendingSave: true
		});

		await expect(manager.retrySave()).resolves.toBe(true);

		expect(save).toHaveBeenCalledTimes(2);
		expect(save.mock.calls[1]?.[0]).toMatchObject({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1W'
		});
		expect(get(manager)).toMatchObject({
			saveError: null,
			loadWarning: null,
			saving: false,
			hasPendingSave: false
		});
	});

	it('does not auto-save routine updates while loadWarning is active until explicit recovery save', async () => {
		vi.useFakeTimers();
		const load = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
			warning: 'Saved preferences file is malformed.'
		});
		const save = vi.fn<(prefs: DesktopPreferences) => Promise<void>>().mockResolvedValue();

		const manager = createDesktopPreferencesManager({ load, save, debounceMs: 50 });
		await manager.load();

		manager.update((current) => ({
			...current,
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '4H'
		}));

		expect(get(manager)).toMatchObject({
			preferences: expect.objectContaining({
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '4H'
			}),
			loadWarning: 'Saved preferences file is malformed.',
			hasPendingSave: false
		});

		await vi.advanceTimersByTimeAsync(200);
		await expect(manager.flush()).resolves.toBe(true);
		expect(save).not.toHaveBeenCalled();

		await expect(manager.retrySave()).resolves.toBe(true);
		expect(save).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '4H'
			})
		);
		expect(get(manager)).toMatchObject({
			loadWarning: null,
			saveError: null,
			hasPendingSave: false
		});
	});
});
