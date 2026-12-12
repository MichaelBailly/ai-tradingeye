import type { AlpacaSubscriptionFeed } from '#lib/server/alpaca/aggregator.ts';
import type { AlpacaWsControlMessage } from '#lib/server/alpaca/wsProtocol.ts';
import type { ReconnectScheduler } from '#lib/server/providers/transport.ts';

const ACKNOWLEDGEMENT_TIMEOUT_MS = 10_000;
const STREAMS = ['bars', 'updatedBars', 'dailyBars'] as const;
type SubscriptionSnapshot = Extract<AlpacaWsControlMessage, { type: 'subscription' }>;

export interface AlpacaFeedRequest {
	action: 'subscribe' | 'unsubscribe';
	symbol: string;
	feed: AlpacaSubscriptionFeed;
}

interface Feed {
	symbol: string;
	feed: AlpacaSubscriptionFeed;
	members: Map<string, number | undefined>;
	state: 'absent' | 'ready' | 'rejected';
}

interface PendingRequest extends AlpacaFeedRequest {
	target: Feed;
	partiallyApplied?: boolean;
}

interface SubscriptionOptions {
	maxSymbols: number;
	scheduleTimer: ReconnectScheduler;
	failed(): void;
	send(request: AlpacaFeedRequest): void;
	changed(): void;
	progress(): void;
	evicted(channelKeys: string[]): void;
}

/** Owns shared upstream subscriptions; Candle aggregation remains per chart channel. */
export function createAlpacaSubscriptions(options: SubscriptionOptions) {
	const feeds = new Map<string, Feed>();
	const members = new Map<string, Feed>();
	const confirmed = {
		bars: new Set<string>(),
		updatedBars: new Set<string>(),
		dailyBars: new Set<string>()
	};
	let connected = false;
	let processing = false;
	let pending: PendingRequest | undefined;
	let cancelDeadline: (() => void) | undefined;

	function finishRequest() {
		cancelDeadline?.();
		cancelDeadline = undefined;
		pending = undefined;
	}

	function fail() {
		connected = false;
		finishRequest();
		options.failed();
	}

	function acknowledge(snapshot: SubscriptionSnapshot) {
		if (!snapshot.complete) return;
		// Only the pending operation may change the previously confirmed full state.
		for (const stream of STREAMS) {
			const targetStream =
				pending && (pending.feed === 'intraday' ? stream !== 'dailyBars' : stream === 'dailyBars');
			const mayChange = (symbol: string) => targetStream && symbol === pending?.symbol;
			const missing = [...confirmed[stream]].some(
				(symbol) => !snapshot[stream].includes(symbol) && !mayChange(symbol)
			);
			const unexpected = snapshot[stream].some(
				(symbol) => !confirmed[stream].has(symbol) && !mayChange(symbol)
			);
			if (missing || unexpected) {
				fail();
				return;
			}
		}
		if (!pending) return;
		const { symbol, feed, action, target } = pending;
		const streams =
			feed === 'intraday' ? (['bars', 'updatedBars'] as const) : (['dailyBars'] as const);
		pending.partiallyApplied = streams.some(
			(stream) => snapshot[stream].includes(symbol) !== confirmed[stream].has(symbol)
		);
		if (
			!streams.every((stream) => snapshot[stream].includes(symbol) === (action === 'subscribe'))
		) {
			return;
		}
		for (const stream of STREAMS) confirmed[stream] = new Set(snapshot[stream]);
		target.state = action === 'subscribe' ? 'ready' : 'absent';
		finishRequest();
		options.progress();
		options.changed();
	}

	function discardUnusedFeeds() {
		for (const [key, feed] of feeds) {
			if (feed.members.size === 0 && feed.state !== 'ready' && pending?.target !== feed) {
				feeds.delete(key);
			}
		}
	}

	function evictForCapacity(incoming: Feed) {
		const subscribedSymbols = new Set(
			[...feeds.values()].filter((f) => f.state === 'ready').map((f) => f.symbol)
		);
		if (subscribedSymbols.has(incoming.symbol) || subscribedSymbols.size < options.maxSymbols) {
			return;
		}
		const idleSymbols = new Map<string, number>();
		for (const symbol of subscribedSymbols) {
			const symbolFeeds = [...feeds.values()].filter((f) => f.symbol === symbol);
			const idleTimes = symbolFeeds.flatMap((f) => [...f.members.values()]);
			if (idleTimes.length > 0 && idleTimes.every((time) => time !== undefined)) {
				idleSymbols.set(symbol, Math.min(...idleTimes));
			}
		}
		const victim = [...idleSymbols].sort((a, b) => a[1] - b[1])[0]?.[0];
		if (!victim) return;
		const evicted: string[] = [];
		for (const feed of feeds.values()) {
			if (feed.symbol !== victim) continue;
			for (const key of feed.members.keys()) {
				evicted.push(key);
				members.delete(key);
			}
			feed.members.clear();
		}
		options.evicted(evicted);
	}

	function pump() {
		if (!connected || pending || processing) return;
		discardUnusedFeeds();
		let target = [...feeds.values()].find((f) => f.state === 'ready' && f.members.size === 0);
		let action: AlpacaFeedRequest['action'] = 'unsubscribe';
		if (!target) {
			target = [...feeds.values()].find((f) => f.state === 'absent' && f.members.size > 0);
			if (!target) return;
			evictForCapacity(target);
			const removal = [...feeds.values()].find((f) => f.state === 'ready' && f.members.size === 0);
			if (removal) target = removal;
			else action = 'subscribe';
		}
		pending = { action, symbol: target.symbol, feed: target.feed, target };
		const request = pending;
		cancelDeadline = options.scheduleTimer(() => {
			if (pending === request) fail();
		}, ACKNOWLEDGEMENT_TIMEOUT_MS);
		try {
			options.send(request);
		} catch {
			fail();
		}
	}

	return {
		add(key: string, symbol: string, feedName: AlpacaSubscriptionFeed) {
			const feedKey = `${symbol}|${feedName}`;
			let feed = feeds.get(feedKey);
			if (!feed) {
				feed = { symbol, feed: feedName, members: new Map(), state: 'absent' };
				feeds.set(feedKey, feed);
			}
			feed.members.set(key, undefined);
			members.set(key, feed);
			pump();
		},
		idle(key: string, since: number) {
			members.get(key)?.members.set(key, since);
		},
		remove(key: string) {
			members.get(key)?.members.delete(key);
			members.delete(key);
			discardUnusedFeeds();
			pump();
		},
		status(key: string): 'ready' | 'rejected' | 'waiting' {
			const feed = members.get(key);
			if (!feed || !connected || (pending?.target === feed && pending.action === 'unsubscribe')) {
				return 'waiting';
			}
			return feed.state === 'absent' ? 'waiting' : feed.state;
		},
		start() {
			connected = true;
			pump();
		},
		stop() {
			connected = false;
			finishRequest();
			for (const feed of feeds.values()) feed.state = 'absent';
			for (const stream of STREAMS) confirmed[stream].clear();
			discardUnusedFeeds();
		},
		receive(controls: AlpacaWsControlMessage[]) {
			if (!connected) return;
			processing = true;
			try {
				for (const control of controls) {
					if (!connected) break;
					if (control.type === 'subscription') {
						acknowledge(control);
					} else if (
						control.type === 'error' &&
						(control.code === 405 ||
							control.code === 409 ||
							/symbol limit|subscription limit/i.test(control.msg))
					) {
						if (!pending || pending.action === 'unsubscribe' || pending.partiallyApplied) {
							fail();
							continue;
						}
						pending.target.state = 'rejected';
						finishRequest();
						options.changed();
					} else if (control.type === 'error') {
						fail();
					}
				}
			} finally {
				processing = false;
			}
			pump();
		}
	};
}
