import { json } from '@sveltejs/kit';
import type { KrakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import {
	DEFAULT_PAIR,
	DEFAULT_TIMEFRAME,
	KRAKEN_INTERVAL_MINUTES,
	isTimeframe,
	normalizePairParam
} from '#lib/types/market.ts';

export function handleGetLive(url: URL, signal: AbortSignal, hub: KrakenLiveHub): Response {
	const rawPair = url.searchParams.get('pair');
	const rawTf = url.searchParams.get('tf');
	const pair = rawPair ? normalizePairParam(rawPair) : DEFAULT_PAIR;
	const tf = rawTf ? rawTf.trim().toUpperCase() : DEFAULT_TIMEFRAME;
	if (!/^[A-Z0-9]+\/[A-Z0-9]+$/.test(pair)) {
		return json({ error: 'Invalid pair. Expected BASE/QUOTE.' }, { status: 400 });
	}
	if (!isTimeframe(tf)) {
		return json(
			{ error: `Unsupported timeframe "${tf}". Supported: 1H, 4H, 1D, 1W, 1M.` },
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
			unsubscribe = hub.subscribe(pair, KRAKEN_INTERVAL_MINUTES[tf === '1M' ? '1D' : tf], {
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
