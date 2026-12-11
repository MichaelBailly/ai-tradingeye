import { KRAKEN_WS_URL, type WebSocketFactory } from '#lib/live/krakenWs.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';

export type LiveHubStatus = 'live' | 'reconnecting';

export interface LiveHubSubscriber {
	onUpdate(updates: LiveOhlcUpdate[]): void;
	onStatusChange(status: LiveHubStatus): void;
}

export interface KrakenLiveHub {
	subscribe(pair: string, intervalMinutes: number, subscriber: LiveHubSubscriber): () => void;
}

export function createKrakenLiveHub(
	options: { webSocketFactory?: WebSocketFactory } = {}
): KrakenLiveHub {
	const factory = options.webSocketFactory ?? ((url) => new WebSocket(url));
	return {
		subscribe(pair, intervalMinutes, subscriber) {
			subscriber.onStatusChange('reconnecting');
			const socket = factory(KRAKEN_WS_URL);
			socket.addEventListener('open', () => {
				subscriber.onStatusChange('live');
				socket.send(
					JSON.stringify({
						method: 'subscribe',
						params: {
							channel: 'ohlc',
							symbol: [pair],
							interval: intervalMinutes,
							snapshot: true
						}
					})
				);
			});
			return () => {};
		}
	};
}
