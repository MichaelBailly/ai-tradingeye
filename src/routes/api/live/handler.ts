import { json } from '@sveltejs/kit';
import type { ProviderRegistry } from '#lib/server/providers/types.ts';
import {
	DEFAULT_INSTRUMENT,
	DEFAULT_TIMEFRAME,
	isTimeframe,
	parseInstrumentId
} from '#lib/types/market.ts';

export function handleGetLive(
	url: URL,
	signal: AbortSignal,
	registry: ProviderRegistry
): Response {
	const rawInstrument = url.searchParams.get('instrument');
	const rawTf = url.searchParams.get('tf');
	const parsed = rawInstrument
		? parseInstrumentId(rawInstrument)
		: parseInstrumentId(DEFAULT_INSTRUMENT);
	const tf = rawTf ? rawTf.trim().toUpperCase() : DEFAULT_TIMEFRAME;
	if (!parsed) {
		return json(
			{ error: 'Invalid instrument. Expected EXCHANGE:SYMBOL (e.g. KRAKEN:BTC/USD).' },
			{ status: 400 }
		);
	}
	if (!isTimeframe(tf)) {
		return json(
			{ error: `Unsupported timeframe "${tf}". Supported: 1H, 4H, 1D, 1W, 1M.` },
			{ status: 400 }
		);
	}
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
