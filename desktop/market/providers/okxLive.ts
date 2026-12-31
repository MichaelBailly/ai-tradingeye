import type { Candle, Timeframe } from '#lib/types/market.ts';
import { OKX_BARS, parseOkxCandle, bucket } from './okxCandles.ts';
import type { ProviderLiveHub } from './types.ts';
import type { WebSocketFactory, WebSocketLike } from './transport.ts';

export interface OkxLiveOptions {
	onSnapshot?: (instrument: string, timeframe: Timeframe, candle: Candle) => void;
	url?: string;
	webSocketFactory?: WebSocketFactory;
	wireSymbol?: (instrument: string) => string | undefined;
}

export function createOkxLiveHub({
	url = 'wss://ws.okx.com/ws/v5/business',
	webSocketFactory = (address) => new WebSocket(address),
	wireSymbol,
	onSnapshot
}: OkxLiveOptions): ProviderLiveHub {
	const subscriptions = new Set<() => void>();
	return {
		dispose() {
			for (const stop of subscriptions) stop();
		},
		subscribe(instrument, timeframe, subscriber) {
			const instId = wireSymbol?.(instrument) ?? instrument.slice(4).replace('/', '-');
			const channel = 'candle' + OKX_BARS[timeframe];
			let active: WebSocketLike | undefined;
			let retry: ReturnType<typeof setTimeout> | undefined;
			let idle: ReturnType<typeof setTimeout> | undefined;
			let freshness: ReturnType<typeof setTimeout> | undefined;
			let failures = 0;
			let live = false;

			function close() {
				clearTimeout(idle);
				clearTimeout(freshness);
				const socket = active;
				active = undefined;
				socket?.close();
			}
			function reconnect(stale = false) {
				close();
				live = false;
				subscriber.onStatusChange(stale || failures >= 2 ? 'stale' : 'reconnecting');
				retry = setTimeout(connect, Math.min(30000, 1000 * 2 ** failures++));
			}
			function connect() {
				let socket: WebSocketLike;
				try {
					socket = webSocketFactory(url);
				} catch {
					reconnect();
					return;
				}
				active = socket;
				const lost = () => {
					if (active === socket) reconnect();
				};
				function heartbeat() {
					clearTimeout(idle);
					idle = setTimeout(() => {
						if (active !== socket) return;
						if (socket.readyState !== 1) {
							lost();
							return;
						}
						socket.send('ping');
						idle = setTimeout(lost, 10000);
					}, 20000);
				}
				function awaitCandle() {
					clearTimeout(freshness);
					freshness = setTimeout(() => {
						if (active === socket) reconnect(true);
					}, 45000);
				}
				heartbeat();
				awaitCandle();
				socket.addEventListener('close', lost);
				socket.addEventListener('error', lost);
				socket.addEventListener('open', () => {
					if (active === socket)
						socket.send(JSON.stringify({ op: 'subscribe', args: [{ channel, instId }] }));
				});
				socket.addEventListener('message', (event) => {
					if (active !== socket) return;
					heartbeat();
					const data = (event as MessageEvent<string>).data;
					if (data === 'pong') return;
					try {
						const msg = JSON.parse(data) as {
							event?: string;
							code?: string;
							arg?: { channel: string; instId: string };
							data?: unknown[];
						};
						if (msg.event === 'error' || msg.code === '64008') {
							reconnect(msg.event === 'error');
							return;
						}
						if (msg.arg?.channel !== channel || msg.arg.instId !== instId || !msg.data?.length)
							return;
						const updates = msg.data.map(parseOkxCandle).sort((a, b) => a.openTime - b.openTime);
						if (updates.some((c) => bucket(c.openTime, timeframe) !== c.openTime)) {
							reconnect(true);
							return;
						}
						for (const candle of updates) onSnapshot?.(instrument, timeframe, candle);
						failures = 0;
						awaitCandle();
						subscriber.onUpdate(
							updates.map((c) => ({ ...c, instrument, timeframe, volumeMode: 'total' as const }))
						);
						if (!live) {
							live = true;
							subscriber.onStatusChange('live');
						}
					} catch {
						reconnect(true);
					}
				});
			}
			subscriber.onStatusChange('reconnecting');
			connect();
			function stop() {
				subscriptions.delete(stop);
				clearTimeout(retry);
				close();
			}
			subscriptions.add(stop);
			return stop;
		}
	};
}
