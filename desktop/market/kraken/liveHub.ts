import {
	KRAKEN_WS_URL,
	parseKrakenWsOhlcMessage,
	type KrakenWsOhlcUpdate,
	type ReconnectScheduler,
	type WebSocketFactory,
	type WebSocketLike
} from '../kraken/wsProtocol.ts';

import type { ConnectionStatus } from '#lib/types/market.ts';

export type LiveHubStatus = ConnectionStatus;

export interface LiveHubSubscriber {
	onUpdate(updates: KrakenWsOhlcUpdate[]): void;
	onStatusChange(status: LiveHubStatus): void;
}

export interface KrakenLiveHub {
	dispose?(): void;
	subscribe(pair: string, intervalMinutes: number, subscriber: LiveHubSubscriber): () => void;
}

interface Channel {
	pair: string;
	intervalMinutes: number;
	listeners: Set<LiveHubSubscriber>;
	rejected?: boolean;
	requestId?: number;
	latest?: KrakenWsOhlcUpdate;
	cancelTeardown?: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export function createKrakenLiveHub(
	options: { webSocketFactory?: WebSocketFactory; scheduleTimer?: ReconnectScheduler } = {}
): KrakenLiveHub {
	const factory = options.webSocketFactory ?? ((url) => new WebSocket(url));
	const scheduleTimer =
		options.scheduleTimer ??
		((fn, delay) => {
			const timer = setTimeout(fn, delay);
			return () => clearTimeout(timer);
		});
	const channels = new Map<string, Channel>();
	let socket: WebSocketLike | null = null;
	let status: LiveHubStatus = 'reconnecting';
	let failedAttempts = 0;
	let nextRequestId = 0;
	let cancelReconnect: (() => void) | undefined;
	let detachSocket: (() => void) | undefined;

	function setStatus(next: LiveHubStatus) {
		if (status === next) return;
		status = next;
		for (const channel of channels.values()) {
			if (!channel.rejected) {
				for (const listener of channel.listeners) listener.onStatusChange(status);
			}
		}
	}
	function reconnect() {
		if (channels.size === 0) return;
		setStatus(failedAttempts >= 3 ? 'stale' : 'reconnecting');
		cancelReconnect = scheduleTimer(
			() => {
				cancelReconnect = undefined;
				openSocket(true);
			},
			Math.min(30_000, 1_000 * 2 ** failedAttempts)
		);
	}

	function send(channel: Channel, method: 'subscribe' | 'unsubscribe' = 'subscribe') {
		if (socket?.readyState !== 1 || channel.rejected) return;
		if (method === 'subscribe') channel.requestId = ++nextRequestId;
		socket.send(
			JSON.stringify({
				method,
				...(method === 'subscribe' ? { req_id: channel.requestId } : {}),
				params: {
					channel: 'ohlc',
					symbol: [channel.pair],
					interval: channel.intervalMinutes,
					...(method === 'subscribe' ? { snapshot: true } : {})
				}
			})
		);
	}
	function openSocket(isReconnect = false) {
		let ws: WebSocketLike;
		try {
			ws = factory(KRAKEN_WS_URL);
		} catch {
			if (isReconnect) failedAttempts += 1;
			reconnect();
			return;
		}
		socket = ws;
		let opened = false;
		const onOpen = () => {
			if (socket !== ws) return;
			opened = true;
			failedAttempts = 0;
			for (const channel of channels.values()) send(channel);
			setStatus('live');
		};
		const onClose = () => {
			if (socket !== ws) return;
			detachSocket?.();
			detachSocket = undefined;
			socket = null;
			for (const channel of channels.values()) channel.requestId = undefined;
			if (!opened && isReconnect) failedAttempts += 1;
			reconnect();
		};
		const onMessage = (event: unknown) => {
			if (socket !== ws) return;
			if (
				typeof event !== 'object' ||
				event === null ||
				!('data' in event) ||
				typeof event.data !== 'string'
			)
				return;
			let message: unknown;
			try {
				message = JSON.parse(event.data);
			} catch {
				return;
			}
			if (isRecord(message) && message.method === 'subscribe' && message.success === false) {
				const result = message.result;
				const requestId = message.req_id;
				// Failed acknowledgements may omit result; req_id still identifies the channel.
				const channel =
					typeof requestId === 'number'
						? [...channels.values()].find((item) => item.requestId === requestId)
						: isRecord(result) && result.channel === 'ohlc'
							? channels.get(JSON.stringify([result.symbol, result.interval]))
							: undefined;
				if (channel && !channel.rejected) {
					channel.rejected = true;
					for (const listener of channel.listeners) listener.onStatusChange('stale');
				}
				return;
			}
			const updates = parseKrakenWsOhlcMessage(event.data);
			for (const channel of channels.values()) {
				if (channel.rejected) continue;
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
	return {
		dispose() {
			for (const channel of channels.values()) channel.cancelTeardown?.();
			channels.clear();
			cancelReconnect?.();
			detachSocket?.();
			socket?.close(1000, 'Shutdown');
			socket = null;
		},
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
			subscriber.onStatusChange(channel.rejected ? 'stale' : status);
			if (channel.latest) subscriber.onUpdate([channel.latest]);
			if (!socket && !cancelReconnect) openSocket();
			let active = true;
			return () => {
				if (!active) return;
				active = false;
				channel.listeners.delete(registration);
				if (channel.listeners.size === 0) {
					channel.cancelTeardown = scheduleTimer(() => {
						send(channel, 'unsubscribe');
						channel.latest = undefined;
						channel.requestId = undefined;
						channel.cancelTeardown = undefined;
						channels.delete(key);
						if (channels.size === 0) {
							cancelReconnect?.();
							cancelReconnect = undefined;
							failedAttempts = 0;
							detachSocket?.();
							detachSocket = undefined;
							const idle = socket;
							socket = null;
							status = 'reconnecting';
							idle?.close(1000, 'No live subscribers');
						}
					}, 5_000);
				}
			};
		}
	};
}

// One hub per server process; construction opens no upstream connection.
export const krakenLiveHub = createKrakenLiveHub();
