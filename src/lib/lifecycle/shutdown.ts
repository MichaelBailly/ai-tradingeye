import { writable, type Readable } from 'svelte/store';
import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
import type { ProviderSettingsClient } from '#lib/ipc/client.ts';
import { DesktopIpcError, normalizeIpcError } from '#lib/ipc/client.ts';
import type { PrepareShutdownResult, ShutdownBlockReason } from '#lib/ipc/types.ts';

export const DEFAULT_SHUTDOWN_DEADLINE_MS = 5_000;

const NON_BLOCKING_WRITE_ERROR_CODES = new Set([
	'invalid_input',
	'not_found',
	'template_name_conflict',
	'template_revision_conflict',
	'provider_authentication_failed',
	'provider_feed_access_denied',
	'provider_unavailable',
	'provider_failure'
]);

function isBlockingWriteError(error: unknown): boolean {
	if (error instanceof DesktopIpcError) {
		return !NON_BLOCKING_WRITE_ERROR_CODES.has(error.code);
	}
	const normalized = normalizeIpcError(error);
	return !NON_BLOCKING_WRITE_ERROR_CODES.has(normalized.code);
}

export interface PendingWriteDrainResult {
	ok: boolean;
	error: string | null;
}

export interface PendingWriteTracker {
	track<T>(promise: Promise<T>, label: string): Promise<T>;
	drain(): Promise<PendingWriteDrainResult>;
	clearDrainError(): void;
	hasInFlight(): boolean;
}

/**
 * Observes in-flight frontend write promises (Drawing Templates, Provider Settings, etc.)
 * so shutdown can await them without ever blindly repeating uncertain mutations.
 */
export function createPendingWriteTracker(): PendingWriteTracker {
	let nextId = 0;
	const inFlight = new Set<number>();
	const watchedIds = new Set<number>();
	const idleWaiters = new Set<() => void>();
	let drainingCount = 0;
	let observedFailure: string | null = null;

	function notifyIfIdle(): void {
		if (inFlight.size === 0 && idleWaiters.size > 0) {
			for (const resolve of idleWaiters) resolve();
			idleWaiters.clear();
		}
	}

	return {
		track<T>(promise: Promise<T>, label: string): Promise<T> {
			const id = ++nextId;
			inFlight.add(id);
			if (drainingCount > 0) {
				watchedIds.add(id);
			}
			return promise.then(
				(value) => {
					inFlight.delete(id);
					watchedIds.delete(id);
					notifyIfIdle();
					return value;
				},
				(error) => {
					inFlight.delete(id);
					const wasWatched = watchedIds.delete(id);
					if (wasWatched && isBlockingWriteError(error) && observedFailure === null) {
						const normalized = normalizeIpcError(error);
						observedFailure = normalized.message || `Unable to finish saving ${label}.`;
					}
					notifyIfIdle();
					throw error;
				}
			);
		},

		async drain(): Promise<PendingWriteDrainResult> {
			drainingCount += 1;
			for (const id of inFlight) {
				watchedIds.add(id);
			}
			try {
				while (inFlight.size > 0) {
					await new Promise<void>((resolve) => {
						idleWaiters.add(resolve);
					});
				}
				if (observedFailure !== null) {
					return { ok: false, error: observedFailure };
				}
				return { ok: true, error: null };
			} finally {
				drainingCount = Math.max(0, drainingCount - 1);
			}
		},

		clearDrainError(): void {
			observedFailure = null;
		},

		hasInFlight(): boolean {
			return inFlight.size > 0;
		}
	};
}

export function trackDrawingTemplateWrites(
	collection: DrawingTemplateCollection,
	tracker: PendingWriteTracker
): DrawingTemplateCollection {
	return {
		list: (type) => collection.list(type),
		create: (type, name, style) =>
			tracker.track(collection.create(type, name, style), 'Drawing Template'),
		rename: (template, name) =>
			tracker.track(collection.rename(template, name), 'Drawing Template'),
		overwrite: (target, style) =>
			tracker.track(collection.overwrite(target, style), 'Drawing Template'),
		delete: (target) => tracker.track(collection.delete(target), 'Drawing Template')
	};
}

export function trackProviderSettingsWrites(
	client: ProviderSettingsClient,
	tracker: PendingWriteTracker
): ProviderSettingsClient {
	return {
		setOkxRegion: (region) => tracker.track(client.setOkxRegion(region), 'provider settings'),
		getConfiguration: () => client.getConfiguration(),
		testConfiguration: (input) => client.testConfiguration(input),
		applyConfiguration: (input) =>
			tracker.track(client.applyConfiguration(input), 'provider settings'),
		clearCredentials: () => tracker.track(client.clearCredentials(), 'provider settings')
	};
}

export interface ShutdownState {
	phase: 'idle' | 'draining' | 'blocked' | 'closing';
	reason: ShutdownBlockReason | null;
	message: string | null;
}

export interface ShutdownCoordinatorOptions {
	flushFrontendWrites: () => Promise<{ ok: boolean; error?: string | null }>;
	prepareBackendShutdown: () => Promise<PrepareShutdownResult>;
	finalizeClose: () => Promise<void>;
	onCancelClose?: () => void;
	deadlineMs?: number;
}

export interface ShutdownCoordinator extends Readable<ShutdownState> {
	requestClose(): Promise<void>;
	retry(): Promise<void>;
	cancelClose(): void;
	quitAnyway(): Promise<void>;
	dispose(): void;
}

const TIMEOUT_SYMBOL = Symbol('shutdown_timeout');

function raceWithDeadline<T>(
	promise: Promise<T>,
	remainingMs: number,
	registerTimer: (timer: ReturnType<typeof setTimeout>) => void,
	clearTimer: (timer: ReturnType<typeof setTimeout>) => void
): Promise<T | typeof TIMEOUT_SYMBOL> {
	if (remainingMs <= 0) {
		return Promise.resolve(TIMEOUT_SYMBOL);
	}
	return new Promise<T | typeof TIMEOUT_SYMBOL>((resolve, reject) => {
		const timer = setTimeout(() => {
			clearTimer(timer);
			resolve(TIMEOUT_SYMBOL);
		}, remainingMs);
		registerTimer(timer);
		promise.then(
			(value) => {
				clearTimeout(timer);
				clearTimer(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				clearTimer(timer);
				reject(error instanceof Error ? error : new Error(normalizeIpcError(error).message));
			}
		);
	});
}

export function createShutdownCoordinator(
	options: ShutdownCoordinatorOptions
): ShutdownCoordinator {
	const deadlineMs = options.deadlineMs ?? DEFAULT_SHUTDOWN_DEADLINE_MS;
	let state: ShutdownState = {
		phase: 'idle',
		reason: null,
		message: null
	};
	const store = writable<ShutdownState>(state);
	const activeTimers = new Set<ReturnType<typeof setTimeout>>();
	let attemptGeneration = 0;
	let disposed = false;

	function publish(next: ShutdownState): void {
		state = next;
		store.set(state);
	}

	function clearAllTimers(): void {
		for (const timer of activeTimers) {
			clearTimeout(timer);
		}
		activeTimers.clear();
	}

	async function runShutdownAttempt(): Promise<void> {
		if (disposed) return;
		const generation = ++attemptGeneration;
		const deadlineAt = Date.now() + deadlineMs;

		publish({ phase: 'draining', reason: null, message: null });

		const registerTimer = (timer: ReturnType<typeof setTimeout>) => {
			activeTimers.add(timer);
		};
		const clearTimer = (timer: ReturnType<typeof setTimeout>) => {
			activeTimers.delete(timer);
		};

		try {
			const frontendResult = await raceWithDeadline(
				options.flushFrontendWrites(),
				deadlineAt - Date.now(),
				registerTimer,
				clearTimer
			);

			if (disposed || generation !== attemptGeneration) return;

			if (frontendResult === TIMEOUT_SYMBOL) {
				publish({
					phase: 'blocked',
					reason: 'timeout',
					message: 'Pending changes did not finish saving within five seconds.'
				});
				return;
			}

			if (!frontendResult.ok) {
				publish({
					phase: 'blocked',
					reason: 'write_failure',
					message:
						frontendResult.error || 'One or more pending changes failed to save before closing.'
				});
				return;
			}

			const backendResult = await raceWithDeadline(
				options.prepareBackendShutdown(),
				deadlineAt - Date.now(),
				registerTimer,
				clearTimer
			);

			if (disposed || generation !== attemptGeneration) return;

			if (backendResult === TIMEOUT_SYMBOL) {
				publish({
					phase: 'blocked',
					reason: 'timeout',
					message: 'Pending changes did not finish saving within five seconds.'
				});
				return;
			}

			if (backendResult.state === 'blocked') {
				publish({
					phase: 'blocked',
					reason: backendResult.reason,
					message: backendResult.message
				});
				return;
			}

			publish({ phase: 'closing', reason: null, message: null });
			await options.finalizeClose();
		} catch (error) {
			if (disposed || generation !== attemptGeneration) return;
			const normalized = normalizeIpcError(error);
			publish({
				phase: 'blocked',
				reason: 'write_failure',
				message: normalized.message || 'Unable to verify that pending writes finished.'
			});
		}
	}

	return {
		subscribe: store.subscribe,

		async requestClose(): Promise<void> {
			if (disposed || state.phase !== 'idle') return;
			await runShutdownAttempt();
		},

		async retry(): Promise<void> {
			if (disposed || state.phase !== 'blocked') return;
			await runShutdownAttempt();
		},

		cancelClose(): void {
			if (disposed || state.phase === 'closing' || state.phase === 'idle') return;
			attemptGeneration += 1;
			clearAllTimers();
			options.onCancelClose?.();
			publish({ phase: 'idle', reason: null, message: null });
		},

		async quitAnyway(): Promise<void> {
			if (disposed || state.phase === 'closing') return;
			attemptGeneration += 1;
			clearAllTimers();
			publish({ phase: 'closing', reason: null, message: null });
			await options.finalizeClose();
		},

		dispose(): void {
			if (disposed) return;
			disposed = true;
			attemptGeneration += 1;
			clearAllTimers();
		}
	};
}
