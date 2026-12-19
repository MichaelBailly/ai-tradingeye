export type FetchFn = typeof fetch;

export interface WebSocketLike {
	readonly readyState: number;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	addEventListener(
		type: 'open' | 'message' | 'close' | 'error',
		listener: (event: unknown) => void
	): void;
	removeEventListener(
		type: 'open' | 'message' | 'close' | 'error',
		listener: (event: unknown) => void
	): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export type ReconnectScheduler = (fn: () => void, delayMs: number) => () => void;
