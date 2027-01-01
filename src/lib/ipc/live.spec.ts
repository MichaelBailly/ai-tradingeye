import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createIpcLiveClient as realCreateIpcLiveClient,
	LIVE_IPC_BUDGETS,
	type LiveBridgeHealth,
	type LiveRecoveryEvent
} from '#lib/ipc/live.ts';
import type {
	LiveChannelLike,
	LiveFrame,
	LiveHealth,
	LiveToken,
	DesktopInvoke
} from '#lib/ipc/types.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import { createMarketDataSession } from '#lib/market/session.ts';
import type { ConnectionStatus, Timeframe } from '#lib/types/market.ts';

interface Deferred<T> {
	promise: Promise<T>;
	resolve(value: T): void;
	reject(error: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

interface SubscribeCall {
	subscription: LiveToken;
	instrument: string;
	timeframe: Timeframe;
	onEvent: LiveChannelLike<LiveFrame>;
	deferred: Deferred<{ subscription: LiveToken }>;
}

interface AckCall {
	subscription: LiveToken;
	sequence: number;
	deferred: Deferred<LiveHealth>;
}

function createHarness(overrides?: {
	autoResolveSubscribe?: boolean;
	autoResolveAck?: LiveHealth | false;
	onUpdate?: (updates: LiveOhlcUpdate[]) => void;
}) {
	const subscribes: SubscribeCall[] = [];
	const acks: AckCall[] = [];
	const unsubscribes: LiveToken[] = [];
	const updates: LiveOhlcUpdate[][] = [];
	const statuses: ConnectionStatus[] = [];
	const healthTransitions: LiveBridgeHealth[] = [];
	const recoveries: LiveRecoveryEvent[] = [];
	let idCounter = 0;

	const autoSub = overrides?.autoResolveSubscribe ?? true;
	const autoAck: LiveHealth | false = overrides?.autoResolveAck ?? { state: 'active' };

	const invoke: DesktopInvoke = async (cmd: string, args?: Record<string, unknown>) => {
		if (cmd === 'subscribe_live') {
			const call: SubscribeCall = {
				subscription: args!.subscription as LiveToken,
				instrument: args!.instrument as string,
				timeframe: args!.timeframe as Timeframe,
				onEvent: testChannel,
				deferred: createDeferred()
			};
			subscribes.push(call);
			if (autoSub) {
				call.deferred.resolve({ subscription: call.subscription });
			}
			return await call.deferred.promise;
		}
		if (cmd === 'ack_live') {
			const call: AckCall = {
				subscription: args!.subscription as LiveToken,
				sequence: args!.sequence as number,
				deferred: createDeferred()
			};
			acks.push(call);
			if (autoAck !== false) {
				call.deferred.resolve(autoAck);
			}
			return await call.deferred.promise;
		}
		if (cmd === 'unsubscribe_live') {
			unsubscribes.push(args!.subscription as LiveToken);
			return null;
		}
		throw new Error(`Unexpected command: ${cmd}`);
	};

	const client = createIpcLiveClient({
		invoke,
		createTokenId: () => `token-${++idCounter}`,
		onUpdate: (batch) => {
			updates.push(batch);
			overrides?.onUpdate?.(batch);
		},
		onStatusChange: (status) => statuses.push(status),
		onBridgeHealthChange: (health) => healthTransitions.push(health),
		onRecoveryRequired: (event) => recoveries.push(event)
	});

	return {
		client,
		subscribes,
		acks,
		unsubscribes,
		updates,
		statuses,
		healthTransitions,
		recoveries
	};
}

function sampleUpdate(overrides?: Partial<LiveOhlcUpdate>): LiveOhlcUpdate {
	return {
		instrument: 'KRAKEN:BTC/USD',
		timeframe: '1H',
		volumeMode: 'total',
		openTime: 1_704_067_200,
		open: 42_000,
		high: 42_500,
		low: 41_800,
		close: 42_250,
		volume: 10.5,
		...overrides
	};
}

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 6; i += 1) {
		await Promise.resolve();
	}
}

afterEach(() => {
	vi.useRealTimers();
});

describe('createIpcLiveClient', () => {
	it('delivers and acknowledges weekly daily contributions through the IPC boundary', async () => {
		const h = createHarness();
		h.client.connect('KRAKEN:BTC/USD', '1W');
		await flushMicrotasks();
		const sub = h.subscribes[0];
		const weekly = sampleUpdate({
			timeframe: '1W',
			volumeMode: 'daily',
			openTime: Date.UTC(2026, 11, 17) / 1000
		});
		sub.onEvent.onmessage!({
			subscription: sub.subscription,
			sequence: 1,
			records: [{ kind: 'ohlc', update: weekly }]
		});
		expect(h.updates).toEqual([[weekly]]);
		expect(h.acks.at(-1)?.sequence).toBe(1);
		expect(h.recoveries).toEqual([]);
		h.client.disconnect();
	});

	it('handles replay before subscribe_live resolves, enforces order, and sends ACKs', async () => {
		const h = createHarness({ autoResolveSubscribe: false, autoResolveAck: { state: 'active' } });
		h.client.connect('KRAKEN:BTC/USD', '1H');

		expect(h.subscribes).toHaveLength(1);
		const sub = h.subscribes[0];
		expect(sub.subscription.id).toBe('token-1');
		expect(sub.subscription.generation).toBeGreaterThan(0);
		expect(sub.onEvent.onmessage).toBeTypeOf('function');

		// Electron replays frame 1 BEFORE subscribe_live resolves
		const update = sampleUpdate();
		sub.onEvent.onmessage!({
			subscription: sub.subscription,
			sequence: 1,
			records: [
				{ kind: 'status', status: 'live' },
				{ kind: 'ohlc', update }
			]
		});

		expect(h.updates).toEqual([[update]]);
		// Registration not yet confirmed, so effective status stays reconnecting until both register + ack succeed
		expect(h.client.getStatus()).toBe('reconnecting');
		expect(h.acks).toHaveLength(1);
		expect(h.acks[0].sequence).toBe(1);

		// Now subscribe_live resolves -> triggers confirmation ack and transitions to live
		sub.deferred.resolve({ subscription: sub.subscription });
		await vi.waitFor(() => {
			expect(h.client.getStatus()).toBe('live');
		});
		expect(h.client.getBridgeHealth()).toEqual({
			state: 'active',
			token: sub.subscription,
			lastAppliedSequence: 1
		});

		h.client.disconnect();
		expect(h.unsubscribes).toEqual([sub.subscription]);
	});

	it('sends idle ack_live every 15s and surfaces resync_required or expired terminal health', async () => {
		vi.useFakeTimers();
		const h = createHarness({ autoResolveSubscribe: true, autoResolveAck: false });
		h.client.connect('KRAKEN:BTC/USD', '1D');

		await vi.waitFor(() => {
			expect(h.acks).toHaveLength(1);
		});
		// Initial idle ack uses sequence 0
		expect(h.acks[0].sequence).toBe(0);
		h.acks[0].deferred.resolve({ state: 'active' });
		await flushMicrotasks();

		// Idle poll fires at 15s
		await vi.advanceTimersByTimeAsync(LIVE_IPC_BUDGETS.idleAckIntervalMs - 1);
		expect(h.acks).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.acks).toHaveLength(2);
		expect(h.acks[1].sequence).toBe(0);

		// Backend reports resync_required(overflow)
		h.acks[1].deferred.resolve({ state: 'resync_required', reason: 'overflow' });
		await flushMicrotasks();
		expect(h.recoveries).toHaveLength(1);
		expect(h.recoveries[0].reason).toBe('overflow');
		expect(h.client.getStatus()).toBe('stale');
		expect(h.client.getActiveToken()).toBeNull();
		expect(h.unsubscribes).toHaveLength(1);
	});

	it('invalidates continuity without acking on sequence gaps, malformed records, or callback errors', () => {
		// 1. Sequence gap (sequence 2 when expecting 1)
		const hGap = createHarness({ autoResolveSubscribe: true, autoResolveAck: false });
		hGap.client.connect('KRAKEN:BTC/USD', '1H');
		const subGap = hGap.subscribes[0];
		subGap.onEvent.onmessage!({
			subscription: subGap.subscription,
			sequence: 2,
			records: [{ kind: 'status', status: 'live' }]
		});
		expect(hGap.acks).toHaveLength(0);
		expect(hGap.client.getStatus()).toBe('stale');
		expect(hGap.recoveries[0]?.reason).toBe('invalid_frame');
		expect(hGap.unsubscribes).toEqual([subGap.subscription]);

		// 2. Malformed record (mismatched instrument)
		const hBad = createHarness({ autoResolveSubscribe: true, autoResolveAck: false });
		hBad.client.connect('KRAKEN:BTC/USD', '1H');
		const subBad = hBad.subscribes[0];
		subBad.onEvent.onmessage!({
			subscription: subBad.subscription,
			sequence: 1,
			records: [{ kind: 'ohlc', update: sampleUpdate({ instrument: 'KRAKEN:ETH/USD' }) }]
		});
		expect(hBad.acks).toHaveLength(0);
		expect(hBad.updates).toEqual([]);
		expect(hBad.recoveries[0]?.reason).toBe('invalid_frame');

		// 3. Invalid daily volumeMode with partialVolume
		const hDaily = createHarness({ autoResolveSubscribe: true, autoResolveAck: false });
		hDaily.client.connect('KRAKEN:BTC/USD', '1M');
		hDaily.subscribes[0].onEvent.onmessage!({
			subscription: hDaily.subscribes[0].subscription,
			sequence: 1,
			records: [
				{
					kind: 'ohlc',
					update: sampleUpdate({ timeframe: '1M', volumeMode: 'daily', partialVolume: true })
				}
			]
		});
		expect(hDaily.acks).toHaveLength(0);
		expect(hDaily.recoveries[0]?.reason).toBe('invalid_frame');

		// 4. Callback error
		const hErr = createHarness({
			autoResolveSubscribe: true,
			autoResolveAck: false,
			onUpdate: () => {
				throw new Error('boom');
			}
		});
		hErr.client.connect('KRAKEN:BTC/USD', '1H');
		hErr.subscribes[0].onEvent.onmessage!({
			subscription: hErr.subscribes[0].subscription,
			sequence: 1,
			records: [{ kind: 'ohlc', update: sampleUpdate() }]
		});
		expect(hErr.acks).toHaveLength(0);
		expect(hErr.recoveries[0]?.reason).toBe('callback_error');
		expect(hErr.client.getStatus()).toBe('stale');
	});

	it('enforces 10s observation deadline, defers unsettled retries, and cleans up late completions', async () => {
		vi.useFakeTimers();
		const h = createHarness({ autoResolveSubscribe: false, autoResolveAck: { state: 'active' } });
		h.client.connect('KRAKEN:BTC/USD', '1H');
		const first = h.subscribes[0];

		// Advance to 10s observation deadline while subscribe_live is still unsettled
		vi.advanceTimersByTime(LIVE_IPC_BUDGETS.observationDeadlineMs);
		expect(h.client.getStatus()).toBe('stale');
		expect(h.recoveries).toHaveLength(1);
		expect(h.recoveries[0].reason).toBe('observation_timeout');

		// Attempting to subscribe while previous native subscribe_live is unsettled defers instead of piling up
		h.client.subscribe('KRAKEN:ETH/USD', '1D');
		expect(h.subscribes).toHaveLength(1);

		// Late completion of first subscribe_live cleans up its token and starts the deferred subscription
		first.deferred.resolve({ subscription: first.subscription });
		await vi.waitFor(() => {
			expect(h.subscribes).toHaveLength(2);
		});
		expect(h.unsubscribes).toContainEqual(first.subscription);
		expect(h.subscribes[1].instrument).toBe('KRAKEN:ETH/USD');
		expect(h.subscribes[1].subscription.generation).toBe(first.subscription.generation + 1);
	});

	it('applies exponential backoff on IPC setup failures and becomes stale after 3 failures', async () => {
		vi.useFakeTimers();
		const h = createHarness({ autoResolveSubscribe: false, autoResolveAck: { state: 'active' } });
		h.client.connect('KRAKEN:BTC/USD', '1H');

		// Failure 1 -> reconnecting, 1s backoff
		h.subscribes[0].deferred.reject({ code: 'provider_unavailable', message: 'down' });
		await flushMicrotasks();
		expect(h.client.getStatus()).toBe('reconnecting');

		await vi.advanceTimersByTimeAsync(1000);
		expect(h.subscribes).toHaveLength(2);
		// Failure 2 -> reconnecting, 2s backoff
		h.subscribes[1].deferred.reject({ code: 'provider_unavailable', message: 'down' });
		await flushMicrotasks();
		expect(h.client.getStatus()).toBe('reconnecting');

		await vi.advanceTimersByTimeAsync(2000);
		expect(h.subscribes).toHaveLength(3);
		// Failure 3 -> stale!
		h.subscribes[2].deferred.reject({ code: 'provider_unavailable', message: 'down' });
		await flushMicrotasks();
		expect(h.client.getStatus()).toBe('stale');

		// Backoff continues at 4s and clears failure count only after subscribe + ack succeed
		await vi.advanceTimersByTimeAsync(4000);
		expect(h.subscribes).toHaveLength(4);
		h.subscribes[3].onEvent.onmessage!({
			subscription: h.subscribes[3].subscription,
			sequence: 1,
			records: [{ kind: 'status', status: 'live' }]
		});
		h.subscribes[3].deferred.resolve({ subscription: h.subscribes[3].subscription });
		await flushMicrotasks();
		expect(h.client.getStatus()).toBe('live');
		h.client.disconnect();
	});

	it('drives MarketDataSession with deterministic IPC live status and Forming Candle updates', async () => {
		const h = createHarness({ autoResolveSubscribe: true, autoResolveAck: { state: 'active' } });
		const session = createMarketDataSession(
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1H',
				candles: [
					{
						openTime: 1_704_067_200,
						open: 42_000,
						high: 42_200,
						low: 41_900,
						close: 42_100,
						volume: 4,
						isClosed: false
					}
				],
				stale: false,
				error: null,
				instruments: [],
				instrumentsStale: false
			},
			{
				transport: {
					loadCandles: vi.fn(),
					listInstruments: vi.fn()
				},
				createLiveClient: (callbacks) =>
					createIpcLiveClient({
						...callbacks,
						invoke: <T>(cmd: string, args?: Record<string, unknown>) => {
							if (cmd === 'subscribe_live') {
								const token = args!.subscription as LiveToken;
								const channel = testChannel;
								// Deterministic immediate replay of status + forming candle update
								queueMicrotask(() => {
									channel.onmessage?.({
										subscription: token,
										sequence: 1,
										records: [
											{ kind: 'status', status: 'live' },
											{
												kind: 'ohlc',
												update: sampleUpdate({ close: 42_600, high: 42_700, volume: 9 })
											}
										]
									});
								});
								return Promise.resolve({ subscription: token } as T);
							}
							if (cmd === 'ack_live') return Promise.resolve({ state: 'active' } as T);
							if (cmd === 'unsubscribe_live') return Promise.resolve(null as T);
							return Promise.reject(new Error(`Unexpected command ${cmd}`));
						}
					})
			}
		);

		let snapshot:
			| {
					status: ConnectionStatus;
					candles: { close: number; high: number; volume: number }[];
			  }
			| undefined;
		const unsub = session.subscribe((value) => {
			snapshot = value;
		});

		session.start();
		await vi.waitFor(() => {
			expect(snapshot?.status).toBe('live');
			expect(snapshot?.candles[0].close).toBe(42_600);
		});
		expect(snapshot?.candles[0].high).toBe(42_700);
		expect(snapshot?.candles[0].volume).toBe(9);

		unsub();
		session.dispose();
		h.client.disconnect();
	});

	it('triggers upstream_reconnect recovery on established drop+recover and blocks OHLC in the same frame', async () => {
		const h = createHarness({ autoResolveSubscribe: true, autoResolveAck: { state: 'active' } });
		h.client.connect('KRAKEN:BTC/USD', '1H');
		await flushMicrotasks();

		const sub1 = h.subscribes[0];
		// Initial connect: reconnecting -> live is NOT an established reconnect.
		sub1.onEvent.onmessage?.({
			subscription: sub1.subscription,
			sequence: 1,
			records: [
				{ kind: 'status', status: 'reconnecting' },
				{ kind: 'status', status: 'live' },
				{ kind: 'ohlc', update: sampleUpdate({ close: 42_100 }) }
			]
		});
		await flushMicrotasks();
		expect(h.recoveries).toHaveLength(0);
		expect(h.updates).toHaveLength(1);
		expect(h.client.getStatus()).toBe('live');

		// Upstream drops -> reconnecting (honest status, no recovery yet).
		sub1.onEvent.onmessage?.({
			subscription: sub1.subscription,
			sequence: 2,
			records: [{ kind: 'status', status: 'reconnecting' }]
		});
		await flushMicrotasks();
		expect(h.recoveries).toHaveLength(0);
		expect(h.client.getStatus()).toBe('reconnecting');

		const acksBeforeReconnect = h.acks.length;

		// Upstream recovers -> live + trailing OHLC in the same frame.
		// Must pause live application immediately, invalidate old token, and request recovery.
		sub1.onEvent.onmessage?.({
			subscription: sub1.subscription,
			sequence: 3,
			records: [
				{ kind: 'status', status: 'live' },
				{ kind: 'ohlc', update: sampleUpdate({ close: 42_999 }) }
			]
		});
		await flushMicrotasks();

		expect(h.recoveries).toEqual([
			{
				reason: 'upstream_reconnect',
				token: sub1.subscription,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1H'
			}
		]);
		expect(h.updates).toHaveLength(1);
		expect(h.client.getActiveToken()).toBeNull();
		expect(h.unsubscribes).toContainEqual(sub1.subscription);
		expect(h.acks).toHaveLength(acksBeforeReconnect);

		// Resuming with a fresh token after history repair must accept initial live status cleanly.
		h.client.subscribe('KRAKEN:BTC/USD', '1H');
		await flushMicrotasks();
		const sub2 = h.subscribes[1];
		expect(sub2.subscription.id).not.toBe(sub1.subscription.id);
		expect(sub2.subscription.generation).toBeGreaterThan(sub1.subscription.generation);

		sub2.onEvent.onmessage?.({
			subscription: sub2.subscription,
			sequence: 1,
			records: [
				{ kind: 'status', status: 'live' },
				{ kind: 'ohlc', update: sampleUpdate({ close: 43_000 }) }
			]
		});
		await flushMicrotasks();
		expect(h.recoveries).toHaveLength(1);
		expect(h.updates).toHaveLength(2);
		expect(h.updates[1][0].close).toBe(43_000);
		expect(h.client.getStatus()).toBe('live');

		h.client.disconnect();
	});

	it('triggers upstream_reconnect recovery when initial stale transitions to live or delayed', async () => {
		const h = createHarness({ autoResolveSubscribe: true, autoResolveAck: { state: 'active' } });
		h.client.connect('KRAKEN:BTC/USD', '1H');
		await flushMicrotasks();

		const sub1 = h.subscribes[0];
		// Emit stale BEFORE ever reaching live/delayed
		sub1.onEvent.onmessage?.({
			subscription: sub1.subscription,
			sequence: 1,
			records: [{ kind: 'status', status: 'stale' }]
		});
		await flushMicrotasks();
		expect(h.recoveries).toHaveLength(0);
		expect(h.client.getStatus()).toBe('stale');

		// Later transitions to live -> must trigger upstream_reconnect and block trailing OHLC
		sub1.onEvent.onmessage?.({
			subscription: sub1.subscription,
			sequence: 2,
			records: [
				{ kind: 'status', status: 'live' },
				{ kind: 'ohlc', update: sampleUpdate({ close: 44_000 }) }
			]
		});
		await flushMicrotasks();

		expect(h.recoveries).toEqual([
			{
				reason: 'upstream_reconnect',
				token: sub1.subscription,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1H'
			}
		]);
		expect(h.updates).toHaveLength(0);
		expect(h.client.getActiveToken()).toBeNull();

		h.client.disconnect();
	});

	it('ignores frames addressed to other concurrent subscriptions on a shared frame bus', async () => {
		const listeners = new Set<(frame: LiveFrame) => void>();
		const broadcast = (frame: LiveFrame) => {
			for (const listener of [...listeners]) listener(frame);
		};
		const onFrame = (handler: (frame: LiveFrame) => void) => {
			listeners.add(handler);
			return () => {
				listeners.delete(handler);
			};
		};
		const invoke: DesktopInvoke = (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'subscribe_live') {
				return Promise.resolve({ subscription: args?.subscription as LiveToken });
			}
			if (cmd === 'ack_live') {
				return Promise.resolve({ state: 'active' }) as never;
			}
			if (cmd === 'unsubscribe_live') {
				return Promise.resolve(null);
			}
			return Promise.reject(new Error(`Unexpected command: ${cmd}`));
		};

		const aUpdates: LiveOhlcUpdate[][] = [];
		const bUpdates: LiveOhlcUpdate[][] = [];
		const aRecoveries: LiveRecoveryEvent[] = [];
		const bRecoveries: LiveRecoveryEvent[] = [];

		const clientA = realCreateIpcLiveClient({
			invoke,
			onFrame,
			createTokenId: () => 'sub-a',
			onUpdate: (batch) => aUpdates.push(batch),
			onRecoveryRequired: (event) => aRecoveries.push(event)
		});
		const clientB = realCreateIpcLiveClient({
			invoke,
			onFrame,
			createTokenId: () => 'sub-b',
			onUpdate: (batch) => bUpdates.push(batch),
			onRecoveryRequired: (event) => bRecoveries.push(event)
		});

		clientA.connect('NASDAQ:AAPL', '1D');
		clientB.connect('NASDAQ:NVDA', '1D');
		await flushMicrotasks();

		const tokenA = clientA.getActiveToken()!;
		const tokenB = clientB.getActiveToken()!;
		expect(tokenA.id).toBe('sub-a');
		expect(tokenB.id).toBe('sub-b');

		broadcast({
			subscription: tokenA,
			sequence: 1,
			records: [
				{ kind: 'status', status: 'live' },
				{
					kind: 'ohlc',
					update: sampleUpdate({ instrument: 'NASDAQ:AAPL', timeframe: '1D', close: 210 })
				}
			]
		});
		broadcast({
			subscription: tokenB,
			sequence: 1,
			records: [
				{ kind: 'status', status: 'live' },
				{
					kind: 'ohlc',
					update: sampleUpdate({ instrument: 'NASDAQ:NVDA', timeframe: '1D', close: 105 })
				}
			]
		});
		await flushMicrotasks();

		expect(aRecoveries).toEqual([]);
		expect(bRecoveries).toEqual([]);
		expect(aUpdates).toHaveLength(1);
		expect(aUpdates[0][0].close).toBe(210);
		expect(bUpdates).toHaveLength(1);
		expect(bUpdates[0][0].close).toBe(105);
		expect(clientA.getStatus()).toBe('live');
		expect(clientB.getStatus()).toBe('live');

		clientA.disconnect();
		clientB.disconnect();
	});
});

let testChannel: { onmessage: ((frame: LiveFrame) => void) | null } = { onmessage: null };
function createIpcLiveClient(options: Parameters<typeof realCreateIpcLiveClient>[0]) {
	return realCreateIpcLiveClient({
		...options,
		onFrame: (handler) => {
			const channel = { onmessage: handler as ((frame: LiveFrame) => void) | null };
			testChannel = channel;
			return () => {
				channel.onmessage = null;
			};
		}
	});
}
