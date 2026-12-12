import type { EventSourceFactory, EventSourceLike } from '#lib/live/sse.ts';

export class FakeEventSource implements EventSourceLike {
	readyState = 0;
	readonly listeners = new Map<string, Set<(event: unknown) => void>>();
	constructor(readonly url: string) {}
	get closed(): boolean {
		return this.readyState === 2;
	}
	addEventListener(type: string, listener: (event: unknown) => void): void {
		const listeners = this.listeners.get(type) ?? new Set();
		listeners.add(listener);
		this.listeners.set(type, listeners);
	}
	removeEventListener(type: string, listener: (event: unknown) => void): void {
		this.listeners.get(type)?.delete(listener);
	}
	close(): void {
		this.readyState = 2;
	}
	open(): void {
		this.readyState = 1;
		this.emit('open');
	}
	emitStatus(status: string): void {
		this.emit('status', status);
	}
	pushUpdates(updates: unknown): void {
		this.emit('ohlc', updates);
	}
	drop(): void {
		this.readyState = 2;
		this.emit('error');
	}
	emit(type: string, payload?: unknown): void {
		for (const listener of this.listeners.get(type) ?? [])
			listener({ data: JSON.stringify(payload) });
	}
}

export function createFakeSseHarness(): {
	streams: FakeEventSource[];
	eventSourceFactory: EventSourceFactory;
} {
	const streams: FakeEventSource[] = [];
	const eventSourceFactory: EventSourceFactory = (url) => {
		const stream = new FakeEventSource(url);
		streams.push(stream);
		return stream;
	};
	return { streams, eventSourceFactory };
}
