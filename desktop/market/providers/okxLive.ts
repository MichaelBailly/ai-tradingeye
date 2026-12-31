import { OKX_BARS, parseOkxCandle, bucket } from './okxCandles.ts';
import type { ProviderLiveHub } from './types.ts';
import type { WebSocketFactory } from './transport.ts';

export interface OkxLiveOptions {
	url?: string;
	webSocketFactory?: WebSocketFactory;
	wireSymbol?: (instrument: string) => string | undefined;
}

export function createOkxLiveHub({
	url = 'wss://ws.okx.com/ws/v5/business',
	webSocketFactory = (address) => new WebSocket(address),
	wireSymbol
}: OkxLiveOptions): ProviderLiveHub {
	return {
		subscribe(instrument, timeframe, subscriber) {
			const instId = wireSymbol?.(instrument) ?? instrument.slice(4).replace('/', '-');
			const channel = 'candle' + OKX_BARS[timeframe];
			const socket = webSocketFactory(url);
			let stopped = false;
			socket.addEventListener('open', () => {
				if (!stopped) socket.send(JSON.stringify({ op: 'subscribe', args: [{ channel, instId }] }));
			});
			socket.addEventListener('message', (event) => {
				if (stopped) return;
				try {
					const msg = JSON.parse((event as MessageEvent<string>).data) as {
						arg?: { channel: string; instId: string };
						data?: unknown[];
					};
					if (msg.arg?.channel !== channel || msg.arg.instId !== instId || !msg.data?.length)
						return;
					const updates = msg.data
						.map(parseOkxCandle)
						.filter((c) => bucket(c.openTime, timeframe) === c.openTime)
						.map((c) => ({
							...c,
							instrument,
							timeframe,
							volumeMode: 'total' as const
						}));
					if (updates.length) {
						subscriber.onUpdate(updates);
						subscriber.onStatusChange('live');
					}
				} catch {
					subscriber.onStatusChange('stale');
				}
			});
			return () => {
				stopped = true;
				socket.close();
			};
		}
	};
}
