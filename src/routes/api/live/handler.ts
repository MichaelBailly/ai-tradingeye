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
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			hub.subscribe(pair, KRAKEN_INTERVAL_MINUTES[tf === '1M' ? '1D' : tf], {
				onStatusChange: (status) =>
					controller.enqueue(encoder.encode(`event: status\ndata: ${JSON.stringify(status)}\n\n`)),
				onUpdate: () => {}
			});
		}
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
