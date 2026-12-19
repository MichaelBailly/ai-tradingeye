import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import type {
	ReconnectScheduler,
	WebSocketFactory,
	WebSocketLike
} from '../providers/transport.ts';
import type {
	ProviderLiveHub,
	ProviderLiveStatus,
	ProviderLiveSubscriber
} from '../providers/types.ts';
import { parseInstrumentId, type Timeframe } from '#lib/types/market.ts';
import {
	createAlpacaBarAggregator,
	getAlpacaFeedForTimeframe,
	type AlpacaBarAggregator,
	type AlpacaSubscriptionFeed
} from '../alpaca/aggregator.ts';
import {
	resolveAlpacaMarketStatus,
	type AlpacaMarketClock,
	type AlpacaMarketSessionStatus
} from '../alpaca/clock.ts';
import type { AlpacaConfig } from '../alpaca/config.ts';
import { createAlpacaSubscriptions, type AlpacaFeedRequest } from '../alpaca/subscriptions.ts';
import { getAlpacaWsUrl, parseAlpacaWsMessages } from '../alpaca/wsProtocol.ts';

export const DEFAULT_ALPACA_MAX_SYMBOLS = 30;
export const DEFAULT_TEARDOWN_GRACE_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface AlpacaLiveHubOptions {
	config: Pick<AlpacaConfig, 'apiKeyId' | 'apiSecretKey' | 'dataFeed'>;
	clock: AlpacaMarketClock;
	webSocketFactory?: WebSocketFactory;
	scheduleTimer?: ReconnectScheduler;
	now?: () => number;
	maxSymbols?: number;
	teardownGraceMs?: number;
}

interface Channel {
	key: string;
	instrument: string;
	symbol: string;
	timeframe: Timeframe;
	feed: AlpacaSubscriptionFeed;
	aggregator: AlpacaBarAggregator;
	listeners: Set<ProviderLiveSubscriber>;
	latest?: LiveOhlcUpdate;
	status?: ProviderLiveStatus;
	cancelTeardown?: () => void;
}

function isFatalSessionError(code: number): boolean {
	return code === 401 || code === 402 || code === 404 || code === 406;
}

export function createAlpacaLiveHub(options: AlpacaLiveHubOptions): ProviderLiveHub {
	const factory = options.webSocketFactory ?? ((url) => new WebSocket(url));
	const scheduleTimer: ReconnectScheduler =
		options.scheduleTimer ??
		((fn, delay) => {
			const timer = setTimeout(fn, delay);
			return () => clearTimeout(timer);
		});
	const now = options.now ?? (() => Date.now());
	const maxSymbols = options.maxSymbols ?? DEFAULT_ALPACA_MAX_SYMBOLS;
	const teardownGraceMs = options.teardownGraceMs ?? DEFAULT_TEARDOWN_GRACE_MS;
	const wsUrl = getAlpacaWsUrl(options.config.dataFeed);

	const channels = new Map<string, Channel>();

	let socket: WebSocketLike | null = null;
	let authenticated = false;
	let subscriptionProgress = false;
	let hubStatus: ProviderLiveStatus | null = null;
	let marketSession: AlpacaMarketSessionStatus | 'unknown' | 'clock_error' = 'unknown';
	let clockCheckInFlight = false;
	let failedAttempts = 0;
	let cancelReconnect: (() => void) | undefined;
	let cancelClockTimer: (() => void) | undefined;
	let detachSocket: (() => void) | undefined;

	const subscriptions = createAlpacaSubscriptions({
		maxSymbols,
		scheduleTimer,
		failed() {
			failedAttempts += 1;
			closeSocketWithoutReconnect('Alpaca subscription state unavailable');
			scheduleReconnect();
		},
		send: sendFeedAction,
		changed: publishStatuses,
		progress() {
			subscriptionProgress = true;
			failedAttempts = 0;
			if (marketSession === 'live' || marketSession === 'delayed') setHubStatus(marketSession);
		},
		evicted(keys) {
			for (const key of keys) {
				const channel = channels.get(key);
				channel?.cancelTeardown?.();
				channel?.aggregator.reset();
				channels.delete(key);
			}
		}
	});

	function channelStatus(channel: Channel): ProviderLiveStatus | null {
		if (hubStatus === 'market_closed' || marketSession === 'clock_error') return hubStatus;
		const state = subscriptions.status(channel.key);
		if (state === 'rejected') return 'stale';
		if (state === 'ready') return hubStatus;
		return hubStatus === null
			? null
			: failedAttempts >= 3 || hubStatus === 'stale'
				? 'stale'
				: 'reconnecting';
	}

	function publishStatuses() {
		for (const channel of channels.values()) {
			const next = channelStatus(channel);
			if (next !== null && next !== channel.status) {
				channel.status = next;
				for (const listener of channel.listeners) listener.onStatusChange(next);
			}
		}
	}

	function setHubStatus(next: ProviderLiveStatus) {
		hubStatus = next;
		publishStatuses();
	}

	function sendFeedAction({ action, symbol, feed }: AlpacaFeedRequest) {
		if (!socket || socket.readyState !== 1 || !authenticated) return;
		const payload =
			feed === 'intraday'
				? { action, bars: [symbol], updatedBars: [symbol] }
				: { action, dailyBars: [symbol] };
		socket.send(JSON.stringify(payload));
	}

	function closeSocketWithoutReconnect(reason = 'No live subscribers') {
		cancelReconnect?.();
		cancelReconnect = undefined;
		detachSocket?.();
		detachSocket = undefined;
		authenticated = false;
		subscriptions.stop();
		const current = socket;
		socket = null;
		current?.close(1000, reason);
	}

	function scheduleReconnect() {
		if (
			channels.size === 0 ||
			marketSession === 'market_closed' ||
			marketSession === 'clock_error'
		) {
			return;
		}
		setHubStatus(failedAttempts >= 3 ? 'stale' : 'reconnecting');
		cancelReconnect = scheduleTimer(
			() => {
				cancelReconnect = undefined;
				openSocket(true);
			},
			Math.min(30_000, 1_000 * 2 ** failedAttempts)
		);
	}

	function openSocket(isReconnect = false) {
		if (channels.size === 0 || (marketSession !== 'live' && marketSession !== 'delayed')) return;
		let ws: WebSocketLike;
		try {
			ws = factory(wsUrl);
		} catch {
			if (isReconnect) failedAttempts += 1;
			scheduleReconnect();
			return;
		}

		socket = ws;
		authenticated = false;
		subscriptionProgress = false;
		subscriptions.stop();

		const onOpen = () => {
			if (socket !== ws) return;
			ws.send(
				JSON.stringify({
					action: 'auth',
					key: options.config.apiKeyId,
					secret: options.config.apiSecretKey
				})
			);
		};

		const onClose = () => {
			if (socket !== ws) return;
			detachSocket?.();
			detachSocket = undefined;
			socket = null;
			authenticated = false;
			subscriptions.stop();
			if (!subscriptionProgress && isReconnect) failedAttempts += 1;
			scheduleReconnect();
		};

		const onMessage = (event: unknown) => {
			if (socket !== ws) return;
			if (
				typeof event !== 'object' ||
				event === null ||
				!('data' in event) ||
				typeof event.data !== 'string'
			) {
				return;
			}

			const { bars, controls } = parseAlpacaWsMessages(event.data);

			for (const control of controls) {
				if (control.type === 'authenticated') {
					authenticated = true;
					subscriptions.start();
				} else if (control.type === 'error' && isFatalSessionError(control.code)) {
					closeSocketWithoutReconnect(control.msg);
					setHubStatus('stale');
					return;
				}
			}
			subscriptions.receive(controls);
			if (socket !== ws) return;

			if (bars.length === 0) return;

			for (const channel of channels.values()) {
				if (subscriptions.status(channel.key) === 'rejected') continue;
				const emitted: LiveOhlcUpdate[] = [];
				for (const bar of bars) {
					if (bar.symbol !== channel.symbol) continue;
					const update = channel.aggregator.apply(bar);
					if (update) {
						channel.latest = update;
						emitted.push(update);
					}
				}
				if (emitted.length > 0) {
					for (const listener of channel.listeners) listener.onUpdate(emitted);
				}
			}
		};

		ws.addEventListener('open', onOpen);
		ws.addEventListener('close', onClose);
		ws.addEventListener('message', onMessage);
		detachSocket = () => {
			ws.removeEventListener('open', onOpen);
			ws.removeEventListener('close', onClose);
			ws.removeEventListener('message', onMessage);
		};
	}

	function refreshMarketClock() {
		if (clockCheckInFlight || channels.size === 0) return;
		clockCheckInFlight = true;
		cancelClockTimer?.();
		cancelClockTimer = undefined;

		void options.clock
			.getClock()
			.then((snapshot) => {
				clockCheckInFlight = false;
				if (channels.size === 0) return;

				const nextSession = resolveAlpacaMarketStatus(snapshot.isOpen, options.config.dataFeed);
				const nextTransitionMs = snapshot.isOpen ? snapshot.nextCloseMs : snapshot.nextOpenMs;
				const delayMs = nextTransitionMs - now();
				if (delayMs > 0 && delayMs <= MAX_TIMEOUT_MS) {
					cancelClockTimer = scheduleTimer(() => {
						cancelClockTimer = undefined;
						refreshMarketClock();
					}, delayMs);
				}

				if (nextSession === 'market_closed') {
					marketSession = 'market_closed';
					failedAttempts = 0;
					closeSocketWithoutReconnect('US market closed');
					setHubStatus('market_closed');
				} else {
					marketSession = nextSession;
					if (authenticated && socket?.readyState === 1) {
						setHubStatus(nextSession);
					} else {
						setHubStatus('reconnecting');
						if (!socket && !cancelReconnect) openSocket();
					}
				}
			})
			.catch(() => {
				clockCheckInFlight = false;
				if (channels.size === 0) return;
				marketSession = 'clock_error';
				closeSocketWithoutReconnect('Market clock unavailable');
				setHubStatus('stale');
			});
	}

	function cleanupChannelAfterGracePeriod(channel: Channel) {
		channel.cancelTeardown = undefined;
		channel.latest = undefined;
		channel.aggregator.reset();
		channels.delete(channel.key);

		subscriptions.remove(channel.key);

		if (channels.size === 0) {
			cancelClockTimer?.();
			cancelClockTimer = undefined;
			failedAttempts = 0;
			marketSession = 'unknown';
			hubStatus = null;
			closeSocketWithoutReconnect('No live subscribers');
		}
	}

	return {
		dispose() {
			for (const channel of channels.values()) {
				channel.cancelTeardown?.();
				cleanupChannelAfterGracePeriod(channel);
			}
		},
		invalidate(instrument, timeframe) {
			const channel = channels.get(`${instrument}|${timeframe}`);
			if (channel) {
				channel.latest = undefined;
				channel.aggregator.reset();
			}
		},
		subscribe(instrument, timeframe, subscriber) {
			const parsed = parseInstrumentId(instrument);
			if (!parsed) {
				subscriber.onStatusChange('stale');
				return () => {};
			}

			const key = `${parsed.id}|${timeframe}`;
			let channel = channels.get(key);
			if (!channel) {
				channel = {
					key,
					instrument: parsed.id,
					symbol: parsed.symbol,
					timeframe,
					feed: getAlpacaFeedForTimeframe(timeframe),
					aggregator: createAlpacaBarAggregator(parsed.id, timeframe),
					listeners: new Set()
				};
				channels.set(key, channel);
			}

			const registration: ProviderLiveSubscriber = {
				onUpdate: (updates) => subscriber.onUpdate(updates),
				onStatusChange: (next) => subscriber.onStatusChange(next)
			};

			channel.cancelTeardown?.();
			channel.cancelTeardown = undefined;
			subscriptions.add(key, channel.symbol, channel.feed);
			channel.listeners.add(registration);

			const status = channelStatus(channel);
			if (status !== null) {
				channel.status = status;
				subscriber.onStatusChange(status);
				if (channel.latest && subscriptions.status(key) !== 'rejected')
					subscriber.onUpdate([channel.latest]);
			}

			if (marketSession === 'unknown') {
				refreshMarketClock();
			} else if (marketSession === 'live' || marketSession === 'delayed') {
				if (!socket && !cancelReconnect) {
					openSocket();
				}
			}

			let active = true;
			return () => {
				if (!active) return;
				active = false;
				channel.listeners.delete(registration);
				if (channel.listeners.size === 0) {
					subscriptions.idle(key, now());
					channel.cancelTeardown = scheduleTimer(
						() => cleanupChannelAfterGracePeriod(channel),
						teardownGraceMs
					);
				}
			};
		}
	};
}
