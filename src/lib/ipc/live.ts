import { Channel, invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { LiveClient, LiveClientCallbacks } from '#lib/live/client.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import {
	isConnectionStatus,
	isTimeframe,
	normalizeInstrumentParam,
	type ConnectionStatus,
	type Timeframe
} from '#lib/types/market.ts';
import { DesktopIpcError, normalizeIpcError } from './startup.ts';
import type {
	LiveChannelFactory,
	LiveChannelLike,
	LiveFrame,
	LiveHealth,
	LiveRecord,
	LiveResyncReason,
	LiveToken,
	SubscribeLiveResponse,
	TauriInvoke
} from './types.ts';

export const LIVE_IPC_BUDGETS = {
	maxFrameRecords: 32,
	maxFrameBytes: 64 * 1024,
	maxPendingRecords: 256,
	maxPendingBytes: 256 * 1024,
	frameAckDeadlineMs: 30_000,
	idleAckIntervalMs: 15_000,
	subscriptionLeaseMs: 60_000,
	observationDeadlineMs: 10_000,
	initialBackoffMs: 1_000,
	maxBackoffMs: 30_000,
	staleFailureThreshold: 3
} as const;

export type LiveContinuityLossReason =
	| LiveResyncReason
	| 'expired'
	| 'invalid_frame'
	| 'callback_error'
	| 'observation_timeout'
	| 'ipc_failure'
	| 'upstream_reconnect';

export type LiveBridgeHealth =
	| { state: 'idle' }
	| { state: 'connecting'; token: LiveToken; consecutiveFailures: number }
	| { state: 'active'; token: LiveToken; lastAppliedSequence: number }
	| {
			state: 'recovery_required';
			reason: LiveContinuityLossReason;
			token: LiveToken | null;
			consecutiveFailures: number;
	  };

export interface LiveRecoveryEvent {
	reason: LiveContinuityLossReason;
	token: LiveToken | null;
	instrument: string;
	timeframe: Timeframe;
}

export interface IpcLiveClientOptions extends LiveClientCallbacks {
	invoke?: TauriInvoke;
	createChannel?: LiveChannelFactory;
	createTokenId?: () => string;
	idleAckIntervalMs?: number;
	observationDeadlineMs?: number;
	initialBackoffMs?: number;
	maxBackoffMs?: number;
	onBridgeHealthChange?: (health: LiveBridgeHealth) => void;
	onRecoveryRequired?: (event: LiveRecoveryEvent) => void;
}

export interface IpcLiveClient extends LiveClient {
	getBridgeHealth(): LiveBridgeHealth;
	getActiveToken(): LiveToken | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export function isLiveToken(value: unknown): value is LiveToken {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === 'string' &&
		value.id.trim().length > 0 &&
		typeof value.generation === 'number' &&
		Number.isSafeInteger(value.generation) &&
		value.generation >= 1
	);
}

export function isLiveHealth(value: unknown): value is LiveHealth {
	if (!isRecord(value) || typeof value.state !== 'string') return false;
	if (value.state === 'active' || value.state === 'expired') return true;
	if (value.state === 'resync_required') {
		return (
			value.reason === 'overflow' ||
			value.reason === 'ack_timeout' ||
			value.reason === 'delivery_failure'
		);
	}
	return false;
}

export function isValidLiveOhlcUpdate(
	value: unknown,
	expectedInstrument: string,
	expectedTimeframe: Timeframe
): value is LiveOhlcUpdate {
	if (!isRecord(value)) return false;
	if (value.instrument !== expectedInstrument || value.timeframe !== expectedTimeframe) {
		return false;
	}
	if (typeof value.timeframe !== 'string' || !isTimeframe(value.timeframe)) return false;
	const validVolumeMode =
		value.volumeMode === 'total' ||
		(value.volumeMode === 'daily' && value.timeframe === '1M' && value.partialVolume === undefined);
	if (!validVolumeMode) return false;
	if (value.partialVolume !== undefined && typeof value.partialVolume !== 'boolean') {
		return false;
	}
	return (
		typeof value.openTime === 'number' &&
		Number.isFinite(value.openTime) &&
		value.openTime >= 0 &&
		typeof value.open === 'number' &&
		Number.isFinite(value.open) &&
		typeof value.high === 'number' &&
		Number.isFinite(value.high) &&
		typeof value.low === 'number' &&
		Number.isFinite(value.low) &&
		typeof value.close === 'number' &&
		Number.isFinite(value.close) &&
		typeof value.volume === 'number' &&
		Number.isFinite(value.volume) &&
		value.volume >= 0
	);
}

function isValidLiveRecord(
	value: unknown,
	expectedInstrument: string,
	expectedTimeframe: Timeframe
): value is LiveRecord {
	if (!isRecord(value) || typeof value.kind !== 'string') return false;
	if (value.kind === 'status') {
		return isConnectionStatus(value.status);
	}
	if (value.kind === 'ohlc') {
		return isValidLiveOhlcUpdate(value.update, expectedInstrument, expectedTimeframe);
	}
	return false;
}

function isSubscribeLiveResponse(value: unknown): value is SubscribeLiveResponse {
	return isRecord(value) && isLiveToken(value.subscription);
}

function defaultCreateTokenId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `live-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function defaultCreateChannel(): LiveChannelLike<LiveFrame> {
	return new Channel<LiveFrame>();
}

export async function subscribeLiveIpc(
	args: {
		subscription: LiveToken;
		instrument: string;
		timeframe: Timeframe;
		onEvent: LiveChannelLike<LiveFrame>;
	},
	invokeFn: TauriInvoke = tauriInvoke
): Promise<SubscribeLiveResponse> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('subscribe_live', {
			subscription: args.subscription,
			instrument: args.instrument,
			timeframe: args.timeframe,
			onEvent: args.onEvent
		});
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isSubscribeLiveResponse(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid subscribe_live response payload received from desktop backend.'
		);
	}
	return raw;
}

export async function ackLiveIpc(
	subscription: LiveToken,
	sequence: number,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<LiveHealth> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('ack_live', {
			subscription,
			sequence
		});
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isLiveHealth(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid ack_live response payload received from desktop backend.'
		);
	}
	return raw;
}

export async function unsubscribeLiveIpc(
	subscription: LiveToken,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<void> {
	try {
		await invokeFn<null>('unsubscribe_live', { subscription });
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}
}

/**
 * Frontend live IPC client implementing ordered, token-scoped acknowledged Tauri Channel delivery.
 */
export function createIpcLiveClient(options: IpcLiveClientOptions): IpcLiveClient {
	const invokeFn = options.invoke ?? tauriInvoke;
	const createChannel = options.createChannel ?? defaultCreateChannel;
	const createTokenId = options.createTokenId ?? defaultCreateTokenId;
	const idleAckIntervalMs = options.idleAckIntervalMs ?? LIVE_IPC_BUDGETS.idleAckIntervalMs;
	const observationDeadlineMs =
		options.observationDeadlineMs ?? LIVE_IPC_BUDGETS.observationDeadlineMs;
	const initialBackoffMs = options.initialBackoffMs ?? LIVE_IPC_BUDGETS.initialBackoffMs;
	const maxBackoffMs = options.maxBackoffMs ?? LIVE_IPC_BUDGETS.maxBackoffMs;

	let generationCounter = 0;
	let activeToken: LiveToken | null = null;
	let activeInstrument: string | null = null;
	let activeTimeframe: Timeframe | null = null;
	let activeChannel: LiveChannelLike<LiveFrame> | null = null;
	let registrationConfirmed = false;
	let lastAppliedSequence = 0;

	let localIpcHealth: 'reconnecting' | 'healthy' | 'stale' = 'reconnecting';
	let providerStatus: ConnectionStatus = 'reconnecting';
	let effectiveStatus: ConnectionStatus = 'reconnecting';
	let bridgeHealth: LiveBridgeHealth = { state: 'idle' };
	let consecutiveFailures = 0;
	let hasEstablishedUpstream = false;
	let sawUpstreamInterruption = false;

	// Serialized ack state (at most one outstanding ack_live invocation).
	let ackInFlight = false;
	let pendingAckSequence: number | null = null;

	// Unsettled native invocations (after observation timeout, defer further calls until settled).
	let unsettledSubscribe = false;
	let unsettledAck = false;
	let deferredSubscribeTarget: { instrument: string; timeframe: Timeframe } | null = null;

	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;

	function computeEffectiveStatus(): ConnectionStatus {
		if (localIpcHealth === 'stale' || providerStatus === 'stale') return 'stale';
		if (localIpcHealth === 'reconnecting' || providerStatus === 'reconnecting') {
			return 'reconnecting';
		}
		return providerStatus;
	}

	function publishStatus(): void {
		const next = computeEffectiveStatus();
		if (next !== effectiveStatus) {
			effectiveStatus = next;
			options.onStatusChange?.(next);
		}
	}

	function setBridgeHealth(next: LiveBridgeHealth): void {
		bridgeHealth = next;
		options.onBridgeHealthChange?.(next);
	}

	function clearTimers(): void {
		if (idleTimer !== null) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
		if (retryTimer !== null) {
			clearTimeout(retryTimer);
			retryTimer = null;
		}
	}

	function detachChannel(): void {
		if (activeChannel) {
			activeChannel.onmessage = null;
			activeChannel = null;
		}
	}

	function bestEffortUnsubscribe(token: LiveToken): void {
		void unsubscribeLiveIpc(token, invokeFn).catch(() => {
			// Best-effort cleanup; never blocks local teardown or disposal.
		});
	}

	function isTokenCurrent(token: LiveToken): boolean {
		return (
			activeToken !== null &&
			activeToken.id === token.id &&
			activeToken.generation === token.generation
		);
	}

	function scheduleIdleAck(token: LiveToken): void {
		if (idleTimer !== null) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
		if (!isTokenCurrent(token)) return;
		idleTimer = setTimeout(() => {
			idleTimer = null;
			if (!isTokenCurrent(token)) return;
			requestAck(token, lastAppliedSequence);
		}, idleAckIntervalMs);
	}

	function invalidateForContinuityLoss(
		reason: LiveContinuityLossReason,
		token: LiveToken | null,
		shouldUnsubscribe: boolean
	): void {
		const instrument = activeInstrument;
		const timeframe = activeTimeframe;

		clearTimers();
		detachChannel();
		activeToken = null;
		registrationConfirmed = false;
		pendingAckSequence = null;
		hasEstablishedUpstream = false;
		sawUpstreamInterruption = false;
		localIpcHealth = reason === 'upstream_reconnect' ? 'reconnecting' : 'stale';
		setBridgeHealth({
			state: 'recovery_required',
			reason,
			token,
			consecutiveFailures
		});
		publishStatus();

		if (shouldUnsubscribe && token) {
			bestEffortUnsubscribe(token);
		}

		if (instrument && timeframe) {
			options.onRecoveryRequired?.({
				reason,
				token,
				instrument,
				timeframe
			});
		}
	}

	function recordIpcFailure(token: LiveToken, allowRetry: boolean): void {
		consecutiveFailures += 1;
		const isStale = consecutiveFailures >= LIVE_IPC_BUDGETS.staleFailureThreshold;
		localIpcHealth = isStale ? 'stale' : 'reconnecting';
		publishStatus();

		if (!allowRetry || !activeInstrument || !activeTimeframe) {
			invalidateForContinuityLoss('ipc_failure', token, true);
			return;
		}

		const targetInstrument = activeInstrument;
		const targetTimeframe = activeTimeframe;
		const delay = Math.min(maxBackoffMs, initialBackoffMs * 2 ** (consecutiveFailures - 1));
		clearTimers();
		detachChannel();
		activeToken = null;
		registrationConfirmed = false;
		setBridgeHealth({
			state: 'connecting',
			token,
			consecutiveFailures
		});

		retryTimer = setTimeout(() => {
			retryTimer = null;
			if (activeInstrument !== targetInstrument || activeTimeframe !== targetTimeframe) return;
			openSubscription(targetInstrument, targetTimeframe);
		}, delay);
	}

	function requestAck(token: LiveToken, sequence: number): void {
		if (!isTokenCurrent(token) || unsettledAck) return;
		if (ackInFlight) {
			pendingAckSequence =
				pendingAckSequence === null ? sequence : Math.max(pendingAckSequence, sequence);
			return;
		}

		ackInFlight = true;
		let timedOut = false;
		const deadlineTimer = setTimeout(() => {
			timedOut = true;
			unsettledAck = true;
			if (isTokenCurrent(token)) {
				invalidateForContinuityLoss('observation_timeout', token, true);
			}
		}, observationDeadlineMs);

		void ackLiveIpc(token, sequence, invokeFn)
			.then((health) => {
				clearTimeout(deadlineTimer);
				ackInFlight = false;
				const wasTimedOut = timedOut;
				if (wasTimedOut) {
					unsettledAck = false;
					return;
				}
				if (!isTokenCurrent(token)) return;

				if (health.state === 'resync_required') {
					invalidateForContinuityLoss(health.reason, token, true);
					return;
				}
				if (health.state === 'expired') {
					invalidateForContinuityLoss('expired', token, false);
					return;
				}

				// Active health confirmed!
				if (registrationConfirmed) {
					consecutiveFailures = 0;
					localIpcHealth = 'healthy';
					setBridgeHealth({
						state: 'active',
						token,
						lastAppliedSequence
					});
					publishStatus();
				}

				if (pendingAckSequence !== null) {
					const nextSeq = pendingAckSequence;
					pendingAckSequence = null;
					requestAck(token, nextSeq);
				} else {
					scheduleIdleAck(token);
				}
			})
			.catch(() => {
				clearTimeout(deadlineTimer);
				ackInFlight = false;
				if (timedOut) {
					unsettledAck = false;
					return;
				}
				if (!isTokenCurrent(token)) return;
				recordIpcFailure(token, false);
			});
	}

	function handleFrame(token: LiveToken, rawFrame: unknown): void {
		if (!isTokenCurrent(token) || !activeInstrument || !activeTimeframe) return;

		if (!isRecord(rawFrame)) {
			invalidateForContinuityLoss('invalid_frame', token, true);
			return;
		}

		const frameToken = rawFrame.subscription;
		if (
			!isLiveToken(frameToken) ||
			frameToken.id !== token.id ||
			frameToken.generation !== token.generation
		) {
			invalidateForContinuityLoss('invalid_frame', token, true);
			return;
		}

		const seq = rawFrame.sequence;
		if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq !== lastAppliedSequence + 1) {
			invalidateForContinuityLoss('invalid_frame', token, true);
			return;
		}

		if (!Array.isArray(rawFrame.records) || rawFrame.records.length === 0) {
			invalidateForContinuityLoss('invalid_frame', token, true);
			return;
		}

		// Validate every record in the frame before applying any of them.
		const expectedInstrument = activeInstrument;
		const expectedTimeframe = activeTimeframe;
		const validated: LiveRecord[] = [];
		for (const item of rawFrame.records) {
			if (!isValidLiveRecord(item, expectedInstrument, expectedTimeframe)) {
				invalidateForContinuityLoss('invalid_frame', token, true);
				return;
			}
			validated.push(item);
		}

		// Apply every record in order before sending acknowledgement.
		try {
			let ohlcBatch: LiveOhlcUpdate[] = [];
			const flushOhlc = () => {
				if (ohlcBatch.length > 0) {
					const toSend = ohlcBatch;
					ohlcBatch = [];
					options.onUpdate(toSend);
				}
			};

			for (const record of validated) {
				if (!isTokenCurrent(token)) return;
				if (record.kind === 'status') {
					flushOhlc();
					const nextStatus = record.status;
					if (nextStatus === 'live' || nextStatus === 'delayed') {
						if (hasEstablishedUpstream && sawUpstreamInterruption) {
							providerStatus = 'reconnecting';
							invalidateForContinuityLoss('upstream_reconnect', token, true);
							return;
						}
						hasEstablishedUpstream = true;
						sawUpstreamInterruption = false;
					} else if (nextStatus === 'reconnecting' || nextStatus === 'stale') {
						if (hasEstablishedUpstream) {
							sawUpstreamInterruption = true;
						}
					}
					providerStatus = nextStatus;
					publishStatus();
				} else {
					ohlcBatch.push(record.update);
				}
			}
			if (!isTokenCurrent(token)) return;
			flushOhlc();
		} catch {
			if (isTokenCurrent(token)) {
				invalidateForContinuityLoss('callback_error', token, true);
			}
			return;
		}

		if (!isTokenCurrent(token)) return;
		lastAppliedSequence = seq;
		requestAck(token, seq);
	}

	function openSubscription(instrument: string, timeframe: Timeframe): void {
		if (unsettledSubscribe) {
			deferredSubscribeTarget = { instrument, timeframe };
			return;
		}

		generationCounter += 1;
		const token: LiveToken = {
			id: createTokenId(),
			generation: generationCounter
		};

		activeToken = token;
		activeInstrument = instrument;
		activeTimeframe = timeframe;
		registrationConfirmed = false;
		lastAppliedSequence = 0;
		pendingAckSequence = null;

		const channel = createChannel();
		activeChannel = channel;
		// Install onmessage and record token BEFORE invoking subscribe_live
		// so synchronous/immediate Rust replay before resolve is handled.
		channel.onmessage = (frame) => {
			handleFrame(token, frame);
		};

		setBridgeHealth({
			state: 'connecting',
			token,
			consecutiveFailures
		});

		let timedOut = false;
		const deadlineTimer = setTimeout(() => {
			timedOut = true;
			unsettledSubscribe = true;
			if (isTokenCurrent(token)) {
				invalidateForContinuityLoss('observation_timeout', token, true);
			}
		}, observationDeadlineMs);

		void subscribeLiveIpc(
			{
				subscription: token,
				instrument,
				timeframe,
				onEvent: channel
			},
			invokeFn
		)
			.then(() => {
				clearTimeout(deadlineTimer);
				if (timedOut) {
					unsettledSubscribe = false;
					// Late subscribe completion after timeout must be cleaned up and never publish.
					bestEffortUnsubscribe(token);
					const deferred = deferredSubscribeTarget;
					deferredSubscribeTarget = null;
					if (deferred) {
						openSubscription(deferred.instrument, deferred.timeframe);
					}
					return;
				}
				if (!isTokenCurrent(token)) {
					bestEffortUnsubscribe(token);
					return;
				}

				registrationConfirmed = true;
				// Immediately perform initial health acknowledgement (or continue with applied seq)
				// so IPC failure count only clears after successful registration + successful ack.
				requestAck(token, lastAppliedSequence);
			})
			.catch((error) => {
				clearTimeout(deadlineTimer);
				if (timedOut) {
					unsettledSubscribe = false;
					const deferred = deferredSubscribeTarget;
					deferredSubscribeTarget = null;
					if (deferred) {
						openSubscription(deferred.instrument, deferred.timeframe);
					}
					return;
				}
				if (!isTokenCurrent(token)) return;
				if (error instanceof DesktopIpcError && error.code === 'subscription_superseded') {
					return;
				}
				recordIpcFailure(token, true);
			});
	}

	function disconnect(): void {
		const previous = activeToken;
		generationCounter += 1;
		clearTimers();
		detachChannel();
		activeToken = null;
		activeInstrument = null;
		activeTimeframe = null;
		registrationConfirmed = false;
		lastAppliedSequence = 0;
		pendingAckSequence = null;
		deferredSubscribeTarget = null;
		hasEstablishedUpstream = false;
		sawUpstreamInterruption = false;
		setBridgeHealth({ state: 'idle' });
		if (previous) {
			bestEffortUnsubscribe(previous);
		}
	}

	function subscribe(instrument: string, timeframe: Timeframe): void {
		const normalizedInstrument = normalizeInstrumentParam(instrument);
		const previous = activeToken;
		clearTimers();
		detachChannel();
		activeToken = null;
		registrationConfirmed = false;
		lastAppliedSequence = 0;
		pendingAckSequence = null;
		consecutiveFailures = 0;
		hasEstablishedUpstream = false;
		sawUpstreamInterruption = false;
		localIpcHealth = 'reconnecting';
		providerStatus = 'reconnecting';
		effectiveStatus = 'reconnecting';
		activeInstrument = normalizedInstrument;
		activeTimeframe = timeframe;

		if (previous) {
			bestEffortUnsubscribe(previous);
		}

		options.onStatusChange?.('reconnecting');
		if (activeInstrument !== normalizedInstrument || activeTimeframe !== timeframe) {
			return;
		}
		openSubscription(normalizedInstrument, timeframe);
	}

	return {
		connect: subscribe,
		subscribe,
		disconnect,
		getStatus: () => effectiveStatus,
		getBridgeHealth: () => bridgeHealth,
		getActiveToken: () => activeToken
	};
}
