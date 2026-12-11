import {
	KRAKEN_WS_URL,
	parseKrakenWsOhlcMessage,
	type WebSocketFactory,
	type WebSocketLike
} from '#lib/live/krakenWs.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';

export type LiveHubStatus = 'live' | 'reconnecting';

export interface LiveHubSubscriber {
	onUpdate(updates: LiveOhlcUpdate[]): void;
	onStatusChange(status: LiveHubStatus): void;
}

export interface KrakenLiveHub {
	subscribe(pair: string, intervalMinutes: number, subscriber: LiveHubSubscriber): () => void;
}

interface Channel {
	pair: string;
	intervalMinutes: number;
	listeners: Set<LiveHubSubscriber>;
	latest?: LiveOhlcUpdate;
	cancelTeardown?: () => void;
}

export function createKrakenLiveHub(
	options: { webSocketFactory?: WebSocketFactory } = {}
): KrakenLiveHub {
	const factory = options.webSocketFactory ?? ((url) => new WebSocket(url));
	const channels = new Map<string, Channel>();
	let socket: WebSocketLike | null = null;
	let status: LiveHubStatus = 'reconnecting';
	function send(channel: Channel, method: 'subscribe' | 'unsubscribe' = 'subscribe') {
		if (socket?.readyState !== 1) return;
		socket.send(
			JSON.stringify({
				method,
				params: {
					channel: 'ohlc',
					symbol: [channel.pair],
					interval: channel.intervalMinutes,
					...(method === 'subscribe' ? { snapshot: true } : {})
				}
			})
		);
	}
	function openSocket() {
		const ws = factory(KRAKEN_WS_URL);
		socket = ws;
		ws.addEventListener('open', () => {
			if (socket !== ws) return;
			status = 'live';
			for (const channel of channels.values()) {
				send(channel);
				for (const listener of channel.listeners) listener.onStatusChange(status);
			}
		});
		ws.addEventListener('close', () => {
			if (socket !== ws) return;
			if (status === 'reconnecting') return;
			status = 'reconnecting';
			for (const channel of channels.values()) {
				for (const listener of channel.listeners) listener.onStatusChange(status);
			}
		});
		ws.addEventListener('message', (event) => {
			if (socket !== ws) return;
			if (
				typeof event !== 'object' ||
				event === null ||
				!('data' in event) ||
				typeof event.data !== 'string'
			)
				return;
			const updates = parseKrakenWsOhlcMessage(event.data);
			for (const channel of channels.values()) {
				const matching = updates.filter(
					(update) =>
						update.pair === channel.pair && update.intervalMinutes === channel.intervalMinutes
				);
				if (matching.length) {
					for (const update of matching) {
						if (!channel.latest || update.openTime >= channel.latest.openTime)
							channel.latest = update;
					}
					for (const listener of channel.listeners) listener.onUpdate(matching);
				}
			}
		});
	}
	return {
		subscribe(pair, intervalMinutes, subscriber) {
			const key = JSON.stringify([pair, intervalMinutes]);
			let channel = channels.get(key);
			if (!channel) {
				channel = { pair, intervalMinutes, listeners: new Set() };
				channels.set(key, channel);
				send(channel);
			}
			// A registration has its own identity even if callbacks are reused.
			const registration: LiveHubSubscriber = {
				onUpdate: (updates) => subscriber.onUpdate(updates),
				onStatusChange: (next) => subscriber.onStatusChange(next)
			};
			channel.cancelTeardown?.();
			channel.cancelTeardown = undefined;
			channel.listeners.add(registration);
			subscriber.onStatusChange(status);
			if (channel.latest) subscriber.onUpdate([channel.latest]);
			if (!socket) openSocket();
			let active = true;
			return () => {
				if (!active) return;
				active = false;
				channel.listeners.delete(registration);
				if (channel.listeners.size === 0) {
					const timer = setTimeout(() => {
						send(channel, 'unsubscribe');
						channels.delete(key);
						if (channels.size === 0) {
							const idle = socket;
							socket = null;
							status = 'reconnecting';
							idle?.close(1000, 'No live subscribers');
						}
					}, 5_000);
					channel.cancelTeardown = () => clearTimeout(timer);
				}
			};
		}
	};
}

// One hub per server process; construction opens no upstream connection.
export const krakenLiveHub = createKrakenLiveHub();
