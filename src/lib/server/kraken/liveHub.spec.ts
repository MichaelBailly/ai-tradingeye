import { describe, expect, it } from 'vitest';
import { createKrakenLiveHub } from './liveHub.ts';

class FakeWebSocket {
	readyState = 0;
	sent: unknown[] = [];
	private listeners = new Map<string, Set<(event: unknown) => void>>();
	constructor(readonly url: string) {}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	close() {
		this.readyState = 3;
		this.emit('close', {});
	}
	addEventListener(type: string, listener: (event: unknown) => void) {
		if (!this.listeners.has(type)) this.listeners.set(type, new Set());
		this.listeners.get(type)!.add(listener);
	}
	removeEventListener(type: string, listener: (event: unknown) => void) {
		this.listeners.get(type)?.delete(listener);
	}
	emit(type: string, event: unknown) {
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}
	open() {
		this.readyState = 1;
		this.emit('open', {});
	}
}

function setup() {
	const sockets: FakeWebSocket[] = [];
	const hub = createKrakenLiveHub({
		webSocketFactory: (url) => {
			const socket = new FakeWebSocket(url);
			sockets.push(socket);
			return socket;
		}
	});
	return { hub, sockets };
}

describe('shared Kraken live hub', () => {
	it('opens lazily and reports connecting and live status with a snapshot subscription', () => {
		const { hub, sockets } = setup();
		expect(sockets).toEqual([]);
		const statuses: string[] = [];
		hub.subscribe('BTC/USD', 60, {
			onUpdate: () => {},
			onStatusChange: (status) => statuses.push(status)
		});
		expect(sockets).toHaveLength(1);
		expect(sockets[0].url).toBe('wss://ws.kraken.com/v2');
		expect(statuses).toEqual(['reconnecting']);
		expect(sockets[0].sent).toEqual([]);
		sockets[0].open();
		expect(statuses).toEqual(['reconnecting', 'live']);
		expect(sockets[0].sent).toEqual([
			{
				method: 'subscribe',
				params: {
					channel: 'ohlc',
					symbol: ['BTC/USD'],
					interval: 60,
					snapshot: true
				}
			}
		]);
	});
});
