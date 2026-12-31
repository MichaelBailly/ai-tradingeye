import { setTimeout as delay } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { DesktopIpcError } from '#lib/ipc/client.ts';
import { parseInstrumentId } from '#lib/types/market.ts';
import { importHistory } from './zip.ts';
export function createArchive(db: DatabaseSync, request: typeof fetch) {
	const jobs = new Map<string, AbortController>();
	const cancelled = new Map<string, number>();
	function cancel(id: string) {
		jobs.get(id)?.abort();
		for (const [key, until] of cancelled) if (until < Date.now()) cancelled.delete(key);
		cancelled.set(id, Date.now() + 180000);
	}
	async function withJob<T>(id: string, run: (signal: AbortSignal) => Promise<T>) {
		if (cancelled.has(id) || jobs.has(id))
			throw new DesktopIpcError('invalid_input', 'Cancelled history job');
		const controller = new AbortController();
		jobs.set(id, controller);
		try {
			return await run(controller.signal);
		} finally {
			if (jobs.get(id) === controller) jobs.delete(id);
		}
	}
	return {
		withJob,
		cancel,
		reset() {
			for (const job of jobs.values()) job.abort();
			jobs.clear();
			cancelled.clear();
		},
		async run<T>(id: string, instrument: string, older: (signal: AbortSignal) => Promise<T>) {
			if (cancelled.has(id) || jobs.has(id))
				throw new DesktopIpcError('invalid_input', 'Cancelled archive job');
			const exchange = parseInstrumentId(instrument)?.exchange;
			if (exchange === 'OKX') return withJob(id, older);
			if (exchange !== 'KRAKEN')
				throw new DesktopIpcError('invalid_input', 'Invalid archive instrument');
			const job = new AbortController();
			const signal = AbortSignal.any([job.signal, AbortSignal.timeout(180000)]);
			const key = 'retry:' + instrument;
			const failure = new DesktopIpcError('provider_failure', 'Archive history unavailable.');
			if (
				Number(
					db.prepare('SELECT updated_at FROM archive_state WHERE key=?').get(key)?.updated_at
				) >
				Date.now() - 300000
			)
				throw failure;
			jobs.set(id, job);
			try {
				for (const wait of [0, 5000, 20000]) {
					if (wait) await delay(wait, undefined, { signal });
					try {
						await importHistory(db, request, signal, instrument);
						signal.throwIfAborted();
						return;
					} catch {
						signal.throwIfAborted();
					}
				}
				db.prepare('INSERT OR REPLACE INTO archive_state VALUES(?,?,?)').run(
					key,
					Date.now(),
					'failed'
				);
				throw failure;
			} finally {
				if (jobs.get(id) === job) jobs.delete(id);
			}
		}
	};
}
