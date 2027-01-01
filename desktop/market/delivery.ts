import type {
	LiveFrame,
	LiveToken,
	LiveRecord,
	LiveHealth,
	LiveResyncReason
} from '#lib/ipc/types.ts';
import type { ProviderLiveHub } from './providers/types.ts';
import type { Timeframe } from '#lib/types/market.ts';

/** Only send the next frame after the renderer has applied the previous one. */
export function createDelivery(subscription: LiveToken, send: (frame: LiveFrame) => void) {
	let sequence = 0;
	let waiting = false;
	let pending: LiveRecord[] = [];
	let pendingBytes = 0;
	let health: LiveHealth = { state: 'active' };
	let detach: (() => void) | undefined;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	let lease: ReturnType<typeof setTimeout> | undefined;

	function stop(next: LiveHealth = { state: 'expired' }) {
		health = next;
		clearTimeout(deadline);
		clearTimeout(lease);
		detach?.();
		detach = undefined;
		pending = [];
		pendingBytes = 0;
	}
	function renew() {
		clearTimeout(lease);
		lease = setTimeout(() => stop(), 60000);
	}
	function invalidate(reason: LiveResyncReason) {
		stop({ state: 'resync_required', reason });
	}
	function flush() {
		if (waiting || !pending.length || health.state !== 'active') return;
		const records: LiveRecord[] = [];
		let bytes = 0;
		while (pending.length && records.length < 32) {
			const size = Buffer.byteLength(JSON.stringify(pending[0]));
			if (bytes + size > 63 * 1024) break;
			bytes += size;
			records.push(pending.shift()!);
		}
		pendingBytes -= bytes;
		waiting = true;
		deadline = setTimeout(() => invalidate('ack_timeout'), 30000);
		try {
			send({ subscription, sequence: ++sequence, records });
		} catch {
			invalidate('delivery_failure');
		}
	}
	function queue(record: LiveRecord) {
		if (health.state !== 'active') return;
		const size = Buffer.byteLength(JSON.stringify(record));
		if (size > 63 * 1024 || pending.length >= 256 || pendingBytes + size > 256 * 1024) {
			invalidate('overflow');
			return;
		}
		pending.push(record);
		pendingBytes += size;
		flush();
	}
	return {
		subscription,
		start(hub: ProviderLiveHub, instrument: string, timeframe: Timeframe) {
			renew();
			const off = hub.subscribe(instrument, timeframe, {
				onStatusChange(status) {
					queue({ kind: 'status', status });
				},
				onUpdate(updates) {
					for (const update of updates) queue({ kind: 'ohlc', update });
				}
			});
			if (health.state === 'active') detach = off;
			else off();
		},
		ack(applied: number) {
			if (health.state !== 'active') return health;
			if (!Number.isSafeInteger(applied) || applied < 0 || applied > sequence)
				invalidate('delivery_failure');
			else {
				renew();
				if (waiting && applied === sequence) {
					waiting = false;
					clearTimeout(deadline);
					flush();
				}
			}
			return health;
		},
		isActive: () => health.state === 'active',
		stop
	};
}
