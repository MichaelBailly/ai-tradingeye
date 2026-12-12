import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import type {
	ReconnectScheduler,
	WebSocketFactory,
	WebSocketLike
} from '#lib/server/kraken/wsProtocol.ts';
import type {
	ProviderLiveHub,
	ProviderLiveStatus,
	ProviderLiveSubscriber
} from '#lib/server/providers/types.ts';
import { parseInstrumentId, type Timeframe } from '#lib/types/market.ts';
import {
	createAlpacaBarAggregator,
	getAlpacaFeedForTimeframe,
	type AlpacaBarAggregator,
	type AlpacaSubscriptionFeed
} from './aggregator';
import {
	resolveAlpacaMarketStatus,
	type AlpacaMarketClock,
	type AlpacaMarketSessionStatus
} from './clock';
import type { AlpacaConfig } from './config';
import { getAlpacaWsUrl, parseAlpacaWsMessages } from './wsProtocol';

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
	rejected?: boolean;
	idleSince?: number;
	cancelTeardown?: () => void;
}

function isSubscriptionLimitError(code: number, msg: string): boolean {
	return code === 405 || code === 409 || /symbol limit|subscription limit/i.test(msg);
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
	const subscribedIntraday = new Set<string>();
	const subscribedDaily = new Set<string>();
	const pendingIntraday = new Set<string>();
	const pendingDaily = new Set<string>();

	let socket: WebSocketLike | null = null;
	let authenticated = false;
	let hubStatus: ProviderLiveStatus | null = null;
	let marketSession: AlpacaMarketSessionStatus | 'unknown' | 'clock_error' = 'unknown';
	let clockCheckInFlight = false;
	let failedAttempts = 0;
	let cancelReconnect: (() => void) | undefined;
	let cancelClockTimer: (() => void) | undefined;
	let detachSocket: (() => void) | undefined;

	function getSubscribedSymbolCount(): number {
		const symbols = new Set<string>();
		for (const symbol of subscribedIntraday) symbols.add(symbol);
		for (const symbol of subscribedDaily) symbols.add(symbol);
		return symbols.size;
	}

	function isSymbolSubscribed(symbol: string): boolean {
		return subscribedIntraday.has(symbol) || subscribedDaily.has(symbol);
	}

	function setHubStatus(next: ProviderLiveStatus) {
		if (hubStatus === next) return;
		hubStatus = next;
		for (const channel of channels.values()) {
			if (!channel.rejected) {
				for (const listener of channel.listeners) listener.onStatusChange(next);
			}
		}
	}

	function sendFeedAction(
		action: 'subscribe' | 'unsubscribe',
		intradaySymbols: string[],
		dailySymbols: string[]
	) {
		if (!socket || socket.readyState !== 1 || !authenticated) return;
		if (intradaySymbols.length === 0 && dailySymbols.length === 0) return;

		const payload: Record<string, unknown> = { action };
		if (intradaySymbols.length > 0) {
			payload.bars = intradaySymbols;
			payload.updatedBars = intradaySymbols;
		}
		if (dailySymbols.length > 0) {
			payload.dailyBars = dailySymbols;
		}
		socket.send(JSON.stringify(payload));
	}

	function clearSubscriptionTracking() {
		subscribedIntraday.clear();
		subscribedDaily.clear();
		pendingIntraday.clear();
		pendingDaily.clear();
	}

	function closeSocketWithoutReconnect(reason = 'No live subscribers') {
		cancelReconnect?.();
		cancelReconnect = undefined;
		detachSocket?.();
		detachSocket = undefined;
		authenticated = false;
		clearSubscriptionTracking();
		const current = socket;
		socket = null;
		current?.close(1000, reason);
	}

	function findOldestIdleSymbol(): string | null {
		const bySymbol = new Map<string, Channel[]>();
		for (const channel of channels.values()) {
			if (channel.rejected) continue;
			const list = bySymbol.get(channel.symbol);
			if (list) list.push(channel);
			else bySymbol.set(channel.symbol, [channel]);
		}

		let oldestSymbol: string | null = null;
		let oldestIdleSince = Infinity;

		for (const [symbol, symbolChannels] of bySymbol.entries()) {
			if (!isSymbolSubscribed(symbol)) continue;
			const allIdle = symbolChannels.every((ch) => ch.listeners.size === 0);
			if (!allIdle) continue;
			const earliestIdle = Math.min(
				...symbolChannels.map((ch) => ch.idleSince ?? Number.POSITIVE_INFINITY)
			);
			if (earliestIdle < oldestIdleSince) {
				oldestIdleSince = earliestIdle;
				oldestSymbol = symbol;
			}
		}

		return oldestSymbol;
	}

	function evictSymbol(symbol: string) {
		const evictIntraday = subscribedIntraday.has(symbol);
		const evictDaily = subscribedDaily.has(symbol);

		for (const channel of [...channels.values()]) {
			if (channel.symbol !== symbol) continue;
			channel.cancelTeardown?.();
			channel.cancelTeardown = undefined;
			channel.latest = undefined;
			channel.aggregator.reset();
			channels.delete(channel.key);
		}

		subscribedIntraday.delete(symbol);
		subscribedDaily.delete(symbol);
		pendingIntraday.delete(symbol);
		pendingDaily.delete(symbol);

		sendFeedAction(
			'unsubscribe',
			evictIntraday ? [symbol] : [],
			evictDaily ? [symbol] : []
		);
	}

	function evictIdleSymbolsForCapacity(incomingSymbol: string) {
		if (isSymbolSubscribed(incomingSymbol)) return;
		while (getSubscribedSymbolCount() >= maxSymbols) {
			const victim = findOldestIdleSymbol();
			if (!victim) break;
			evictSymbol(victim);
		}
	}

	function subscribeChannelOnSocket(channel: Channel) {
		if (!authenticated || !socket || socket.readyState !== 1 || channel.rejected) return;
		const targetSet = channel.feed === 'intraday' ? subscribedIntraday : subscribedDaily;
		const pendingSet = channel.feed === 'intraday' ? pendingIntraday : pendingDaily;
		if (targetSet.has(channel.symbol)) return;

		evictIdleSymbolsForCapacity(channel.symbol);
		targetSet.add(channel.symbol);
		pendingSet.add(channel.symbol);

		sendFeedAction(
			'subscribe',
			channel.feed === 'intraday' ? [channel.symbol] : [],
			channel.feed === 'daily' ? [channel.symbol] : []
		);
	}

	function subscribeAllActiveChannelsOnSocket() {
		if (!authenticated || !socket || socket.readyState !== 1) return;
		const intraday: string[] = [];
		const daily: string[] = [];

		for (const channel of channels.values()) {
			if (channel.rejected) continue;
			if (channel.feed === 'intraday') {
				if (!subscribedIntraday.has(channel.symbol)) {
					subscribedIntraday.add(channel.symbol);
					pendingIntraday.add(channel.symbol);
					intraday.push(channel.symbol);
				}
			} else {
				if (!subscribedDaily.has(channel.symbol)) {
					subscribedDaily.add(channel.symbol);
					pendingDaily.add(channel.symbol);
					daily.push(channel.symbol);
				}
			}
		}

		sendFeedAction('subscribe', intraday, daily);
	}

	function scheduleReconnect() {
		if (channels.size === 0 || marketSession === 'market_closed' || marketSession === 'clock_error') {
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
		clearSubscriptionTracking();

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
			const wasAuthenticated = authenticated;
			detachSocket?.();
			detachSocket = undefined;
			socket = null;
			authenticated = false;
			clearSubscriptionTracking();
			if (!wasAuthenticated && isReconnect) failedAttempts += 1;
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
					failedAttempts = 0;
					subscribeAllActiveChannelsOnSocket();
					if (marketSession === 'live' || marketSession === 'delayed') {
						setHubStatus(marketSession);
					}
				} else if (control.type === 'subscription') {
					for (const sym of control.bars) pendingIntraday.delete(sym);
					for (const sym of control.updatedBars) pendingIntraday.delete(sym);
					for (const sym of control.dailyBars) pendingDaily.delete(sym);
				} else if (control.type === 'error') {
					if (isSubscriptionLimitError(control.code, control.msg)) {
						for (const channel of channels.values()) {
							const isPending =
								channel.feed === 'intraday'
									? pendingIntraday.has(channel.symbol)
									: pendingDaily.has(channel.symbol);
							if (isPending && !channel.rejected) {
								channel.rejected = true;
								if (channel.feed === 'intraday') {
									subscribedIntraday.delete(channel.symbol);
									pendingIntraday.delete(channel.symbol);
								} else {
									subscribedDaily.delete(channel.symbol);
									pendingDaily.delete(channel.symbol);
								}
								for (const listener of channel.listeners) listener.onStatusChange('stale');
							}
						}
					} else if (isFatalSessionError(control.code)) {
						closeSocketWithoutReconnect(control.msg);
						setHubStatus('stale');
						return;
					}
				}
			}

			if (bars.length === 0) return;

			for (const channel of channels.values()) {
				if (channel.rejected) continue;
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

				const nextSession = resolveAlpacaMarketStatus(
					snapshot.isOpen,
					options.config.dataFeed
				);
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

		const stillNeeded = [...channels.values()].some(
			(other) => !other.rejected && other.symbol === channel.symbol && other.feed === channel.feed
		);
		if (!stillNeeded) {
			if (channel.feed === 'intraday' && subscribedIntraday.has(channel.symbol)) {
				subscribedIntraday.delete(channel.symbol);
				pendingIntraday.delete(channel.symbol);
				sendFeedAction('unsubscribe', [channel.symbol], []);
			} else if (channel.feed === 'daily' && subscribedDaily.has(channel.symbol)) {
				subscribedDaily.delete(channel.symbol);
				pendingDaily.delete(channel.symbol);
				sendFeedAction('unsubscribe', [], [channel.symbol]);
			}
		}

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
		subscribe(instrument, timeframe, subscriber) {
			const parsed = parseInstrumentId(instrument);
			if (!parsed) {
				subscriber.onStatusChange('stale');
				return () => {};
			}

			const key = `${parsed.id}|${timeframe}`;
			let channel = channels.get(key);
			const isNewChannel = !channel;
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
			channel.idleSince = undefined;
			channel.listeners.add(registration);

			if (channel.rejected) {
				subscriber.onStatusChange('stale');
			} else if (hubStatus !== null) {
				subscriber.onStatusChange(hubStatus);
				if (channel.latest) subscriber.onUpdate([channel.latest]);
			}

			if (marketSession === 'unknown') {
				refreshMarketClock();
			} else if (marketSession === 'live' || marketSession === 'delayed') {
				if (authenticated && socket?.readyState === 1) {
					if (isNewChannel) subscribeChannelOnSocket(channel);
				} else if (!socket && !cancelReconnect) {
					openSocket();
				}
			}

			let active = true;
			return () => {
				if (!active) return;
				active = false;
				channel.listeners.delete(registration);
				if (channel.listeners.size === 0) {
					channel.idleSince = now();
					channel.cancelTeardown = scheduleTimer(
						() => cleanupChannelAfterGracePeriod(channel),
						teardownGraceMs
					);
				}
			};
		}
	};
}
