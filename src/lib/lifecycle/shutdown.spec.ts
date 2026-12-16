import { get } from 'svelte/store';
import { describe, expect, it, vi } from 'vitest';
import { DesktopIpcError } from '#lib/ipc/startup.ts';
import type { PrepareShutdownResult } from '#lib/ipc/types.ts';
import { createPendingWriteTracker, createShutdownCoordinator } from './shutdown.ts';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe('createPendingWriteTracker', () => {
	it('observes in-flight writes to completion without replaying mutations', async () => {
		const tracker = createPendingWriteTracker();
		const write = deferred<string>();
		const tracked = tracker.track(write.promise, 'template');

		expect(tracker.hasInFlight()).toBe(true);
		const drain = tracker.drain();

		let drained = false;
		void drain.then(() => {
			drained = true;
		});
		await Promise.resolve();
		expect(drained).toBe(false);

		write.resolve('ok');
		await expect(tracked).resolves.toBe('ok');
		await expect(drain).resolves.toEqual({ ok: true, error: null });
		expect(tracker.hasInFlight()).toBe(false);
	});

	it('reports storage failures during drain but ignores domain validation/conflict errors', async () => {
		const tracker = createPendingWriteTracker();

		// Validation conflict does not block shutdown
		const conflictWrite = deferred<void>();
		const trackedConflict = tracker.track(conflictWrite.promise, 'template');
		const firstDrain = tracker.drain();
		conflictWrite.reject(new DesktopIpcError('template_name_conflict', 'Name already exists.'));
		await expect(trackedConflict).rejects.toThrow('Name already exists.');
		await expect(firstDrain).resolves.toEqual({ ok: true, error: null });

		// Storage failure blocks shutdown
		const failingWrite = deferred<void>();
		const trackedFail = tracker.track(failingWrite.promise, 'template');
		const secondDrain = tracker.drain();
		failingWrite.reject(new DesktopIpcError('storage_failure', 'Disk write failed.'));
		await expect(trackedFail).rejects.toThrow('Disk write failed.');
		await expect(secondDrain).resolves.toEqual({ ok: false, error: 'Disk write failed.' });

		// Clearing drain error resets for subsequent closes
		tracker.clearDrainError();
		await expect(tracker.drain()).resolves.toEqual({ ok: true, error: null });
	});
});

describe('createShutdownCoordinator', () => {
	it('flushes frontend writes, calls prepare_shutdown, and finalizes close when ready', async () => {
		const order: string[] = [];
		const coordinator = createShutdownCoordinator({
			flushFrontendWrites: () => {
				order.push('flush');
				return Promise.resolve({ ok: true });
			},
			prepareBackendShutdown: () => {
				order.push('prepare');
				return Promise.resolve({ state: 'ready' });
			},
			finalizeClose: () => {
				order.push('finalize');
				return Promise.resolve();
			}
		});

		await coordinator.requestClose();

		expect(order).toEqual(['flush', 'prepare', 'finalize']);
		expect(get(coordinator)).toEqual({
			phase: 'closing',
			reason: null,
			message: null
		});
	});

	it('enforces a single five-second overall deadline covering both frontend flush and prepare_shutdown', async () => {
		vi.useFakeTimers();
		try {
			const frontendFlush = deferred<{ ok: boolean }>();
			const backendPrepare = deferred<PrepareShutdownResult>();
			const finalizeClose = vi.fn().mockResolvedValue(undefined);

			const coordinator = createShutdownCoordinator({
				flushFrontendWrites: () => frontendFlush.promise,
				prepareBackendShutdown: () => backendPrepare.promise,
				finalizeClose,
				deadlineMs: 5_000
			});

			const closePromise = coordinator.requestClose();
			expect(get(coordinator).phase).toBe('draining');

			// Frontend flush takes 3 seconds of the 5-second budget
			await vi.advanceTimersByTimeAsync(3_000);
			frontendFlush.resolve({ ok: true });
			await Promise.resolve();
			await Promise.resolve();
			expect(get(coordinator).phase).toBe('draining');

			// Backend prepare_shutdown only gets the remaining 2 seconds (no second 5s allowance)
			await vi.advanceTimersByTimeAsync(1_999);
			expect(get(coordinator).phase).toBe('draining');

			await vi.advanceTimersByTimeAsync(1);
			await closePromise;

			expect(get(coordinator)).toMatchObject({
				phase: 'blocked',
				reason: 'timeout'
			});
			expect(finalizeClose).not.toHaveBeenCalled();

			// Clean up unresolved deferred
			backendPrepare.resolve({ state: 'ready' });
			coordinator.dispose();
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps window open on timeout/failure and supports Retry, Cancel Close, and Quit Anyway', async () => {
		const onCancelClose = vi.fn();
		const finalizeClose = vi.fn().mockResolvedValue(undefined);
		let attempt = 0;

		const coordinator = createShutdownCoordinator({
			flushFrontendWrites: () => Promise.resolve({ ok: true }),
			prepareBackendShutdown: () => {
				attempt += 1;
				if (attempt === 1) {
					return Promise.resolve({
						state: 'blocked',
						reason: 'timeout',
						message: 'Pending writes did not finish within 5 seconds.'
					});
				}
				if (attempt === 2) {
					return Promise.resolve({
						state: 'blocked',
						reason: 'write_failure',
						message: 'SQLite disk full.'
					});
				}
				return Promise.resolve({ state: 'ready' });
			},
			finalizeClose,
			onCancelClose
		});

		// Attempt 1 -> blocked (timeout)
		await coordinator.requestClose();
		expect(get(coordinator)).toEqual({
			phase: 'blocked',
			reason: 'timeout',
			message: 'Pending writes did not finish within 5 seconds.'
		});
		expect(finalizeClose).not.toHaveBeenCalled();

		// Duplicate OS close while blocked does not start another cycle or close window
		await coordinator.requestClose();
		expect(attempt).toBe(1);

		// Retry -> attempt 2 -> blocked (write_failure)
		await coordinator.retry();
		expect(attempt).toBe(2);
		expect(get(coordinator)).toEqual({
			phase: 'blocked',
			reason: 'write_failure',
			message: 'SQLite disk full.'
		});

		// Cancel Close -> returns to idle, keeps window open, calls onCancelClose
		coordinator.cancelClose();
		expect(onCancelClose).toHaveBeenCalledTimes(1);
		expect(get(coordinator)).toEqual({
			phase: 'idle',
			reason: null,
			message: null
		});

		// Subsequent close -> attempt 3 -> ready -> finalizes close
		await coordinator.requestClose();
		expect(attempt).toBe(3);
		expect(finalizeClose).toHaveBeenCalledTimes(1);
	});

	it('Quit Anyway explicitly finalizes close immediately even while blocked', async () => {
		const finalizeClose = vi.fn().mockResolvedValue(undefined);
		const coordinator = createShutdownCoordinator({
			flushFrontendWrites: () =>
				Promise.resolve({ ok: false, error: 'Unable to save Drawing changes.' }),
			prepareBackendShutdown: vi.fn().mockResolvedValue({ state: 'ready' }),
			finalizeClose
		});

		await coordinator.requestClose();
		expect(get(coordinator)).toEqual({
			phase: 'blocked',
			reason: 'write_failure',
			message: 'Unable to save Drawing changes.'
		});
		expect(finalizeClose).not.toHaveBeenCalled();

		await coordinator.quitAnyway();
		expect(finalizeClose).toHaveBeenCalledTimes(1);
		expect(get(coordinator).phase).toBe('closing');
	});
});
