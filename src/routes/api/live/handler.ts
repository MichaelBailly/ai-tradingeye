import { json } from '@sveltejs/kit';
import { parseMarketQueryParams } from '#lib/server/api/marketQuery.ts';
import type { ProviderRegistry } from '#lib/server/providers/types.ts';

export function handleGetLive(url: URL, signal: AbortSignal, registry: ProviderRegistry): Response {
	const parsedQuery = parseMarketQueryParams(url);
	if (!parsedQuery.ok) {
		return parsedQuery.response;
	}
	const { instrument: parsed, timeframe: tf } = parsedQuery;
	const provider = registry.resolveInstrument(parsed.id);
	if (!provider) {
		return json(
			{ error: `Unsupported instrument exchange "${parsed.exchange}".` },
			{ status: 400 }
		);
	}
	const encoder = new TextEncoder();
	let stopped = false;
	let unsubscribe: (() => void) | undefined;
	let keepalive: ReturnType<typeof setInterval> | undefined;
	let streamController: ReadableStreamDefaultController<Uint8Array>;

	function cleanup() {
		if (stopped) return;
		stopped = true;
		clearInterval(keepalive);
		signal.removeEventListener('abort', onAbort);
		unsubscribe?.();
	}
	function onAbort() {
		if (stopped) return;
		cleanup();
		streamController.close();
	}
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			streamController = controller;
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener('abort', onAbort, { once: true });
			const emit = (frame: string) => {
				if (!stopped) controller.enqueue(encoder.encode(frame));
			};
			keepalive = setInterval(() => emit(': keepalive\n\n'), 15_000);
			unsubscribe = provider.liveHub.subscribe(parsed.id, tf, {
				onStatusChange: (status) => emit(`event: status\ndata: ${JSON.stringify(status)}\n\n`),
				onUpdate: (updates) => emit(`event: ohlc\ndata: ${JSON.stringify(updates)}\n\n`)
			});
			// A synchronous hub callback may have triggered request cancellation.
			if (stopped) unsubscribe();
		},
		cancel: cleanup
	});
	return new Response(body, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no'
		}
	});
}
