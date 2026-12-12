import type { Drawing, DrawingsResponse } from '#lib/types/drawings.ts';
import { formatInstrumentForUrl } from '#lib/url/chartQuery.ts';
import type { DrawingPersistence } from './editing';

/** Existing owned Drawing endpoints; no lifecycle decisions live in this adapter. */
export function createHttpDrawingPersistence(
	request: typeof fetch = (...args) => fetch(...args)
): DrawingPersistence & {
	load(instrument: string, signal?: AbortSignal): Promise<Drawing[]>;
} {
	async function save(url: string, method: string, input: unknown): Promise<Drawing> {
		const response = await request(url, {
			method,
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(input)
		});
		if (!response.ok) throw new Error(`Failed to persist drawing (${response.status})`);
		return (await response.json()) as Drawing;
	}
	return {
		async load(instrument, signal) {
			const response = await request(
				`/api/drawings?${new URLSearchParams({
					instrument: formatInstrumentForUrl(instrument)
				})}`,
				{ signal }
			);
			if (!response.ok) return [];
			const payload = (await response.json()) as Partial<DrawingsResponse>;
			return Array.isArray(payload.drawings) ? payload.drawings : [];
		},
		create: (input) => save('/api/drawings', 'POST', input),
		update: (id, patch) => save(`/api/drawings/${encodeURIComponent(id)}`, 'PATCH', patch),
		async delete(id) {
			const response = await request(`/api/drawings/${encodeURIComponent(id)}`, {
				method: 'DELETE'
			});
			if (!response.ok && response.status !== 404)
				throw new Error(`Failed to delete drawing (${response.status})`);
		}
	};
}
