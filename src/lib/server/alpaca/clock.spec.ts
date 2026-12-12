import { describe, expect, it, vi } from 'vitest';
import { createAlpacaMarketClock, resolveAlpacaMarketStatus } from '#lib/server/alpaca/clock.ts';
import { createAlpacaConfig } from '#lib/server/alpaca/config.ts';
import type { FetchFn } from '#lib/server/providers/transport.ts';

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

describe('Alpaca US Market Clock (/v2/clock)', () => {
	it('queries /v2/clock respecting ALPACA_PAPER and caches until next_close when open', async () => {
		let nowMs = Date.parse('2025-07-03T15:00:00Z'); // 11:00 ET on early-close July 3
		const fetchImpl = vi.fn<FetchFn>().mockResolvedValue(
			jsonResponse({
				timestamp: '2025-07-03T11:00:00-04:00',
				is_open: true,
				next_open: '2025-07-07T09:30:00-04:00',
				next_close: '2025-07-03T13:00:00-04:00' // 17:00 UTC early close
			})
		);

		const paperConfig = createAlpacaConfig({
			apiKeyId: 'PKTEST',
			apiSecretKey: 'SECRET',
			paper: true,
			dataFeed: 'delayed_sip'
		})!;
		const clock = createAlpacaMarketClock({
			config: paperConfig,
			fetch: fetchImpl,
			now: () => nowMs
		});

		const first = await clock.getClock();
		expect(first).toEqual({
			isOpen: true,
			timestampMs: Date.parse('2025-07-03T11:00:00-04:00'),
			nextOpenMs: Date.parse('2025-07-07T09:30:00-04:00'),
			nextCloseMs: Date.parse('2025-07-03T13:00:00-04:00')
		});
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(fetchImpl).toHaveBeenCalledWith(
			'https://paper-api.alpaca.markets/v2/clock',
			expect.objectContaining({
				headers: expect.objectContaining({
					'APCA-API-KEY-ID': 'PKTEST',
					'APCA-API-SECRET-KEY': 'SECRET'
				})
			})
		);

		// Still before early close (12:59:59 ET): served from cache
		nowMs = Date.parse('2025-07-03T12:59:59-04:00');
		const cached = await clock.getClock();
		expect(cached.isOpen).toBe(true);
		expect(fetchImpl).toHaveBeenCalledTimes(1);

		// At early close boundary (13:00:00 ET): cache expired, re-fetches
		fetchImpl.mockResolvedValueOnce(
			jsonResponse({
				timestamp: '2025-07-03T13:00:00-04:00',
				is_open: false,
				next_open: '2025-07-07T09:30:00-04:00',
				next_close: '2025-07-07T16:00:00-04:00'
			})
		);
		nowMs = Date.parse('2025-07-03T13:00:00-04:00');
		const closed = await clock.getClock();
		expect(closed.isOpen).toBe(false);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it('uses live trading base URL when ALPACA_PAPER=false and caches until next_open when closed', async () => {
		let nowMs = Date.parse('2025-01-18T15:00:00Z'); // Saturday before MLK holiday Monday
		const fetchImpl = vi.fn<FetchFn>().mockResolvedValue(
			jsonResponse({
				timestamp: '2025-01-18T10:00:00-05:00',
				is_open: false,
				next_open: '2025-01-21T09:30:00-05:00', // Tuesday open after holiday
				next_close: '2025-01-21T16:00:00-05:00'
			})
		);

		const liveConfig = createAlpacaConfig({
			apiKeyId: 'AKLIVE',
			apiSecretKey: 'LIVESECRET',
			paper: false,
			dataFeed: 'sip'
		})!;
		const clock = createAlpacaMarketClock({
			config: liveConfig,
			fetch: fetchImpl,
			now: () => nowMs
		});

		const first = await clock.getClock();
		expect(first.isOpen).toBe(false);
		expect(fetchImpl).toHaveBeenCalledWith(
			'https://api.alpaca.markets/v2/clock',
			expect.anything()
		);

		// Holiday Monday afternoon: still cached until Tuesday 09:30 ET
		nowMs = Date.parse('2025-01-20T14:00:00-05:00');
		await clock.getClock();
		expect(fetchImpl).toHaveBeenCalledTimes(1);

		// Tuesday 09:30 ET: cache expires and re-fetches
		fetchImpl.mockResolvedValueOnce(
			jsonResponse({
				timestamp: '2025-01-21T09:30:00-05:00',
				is_open: true,
				next_open: '2025-01-22T09:30:00-05:00',
				next_close: '2025-01-21T16:00:00-05:00'
			})
		);
		nowMs = Date.parse('2025-01-21T09:30:00-05:00');
		const opened = await clock.getClock();
		expect(opened.isOpen).toBe(true);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it('falls back to a short safety TTL when next transition is not in the future and coalesces concurrent calls', async () => {
		let nowMs = Date.parse('2025-01-21T16:00:05-05:00');
		let resolveFetch!: (res: Response) => void;
		const fetchImpl = vi.fn<FetchFn>().mockImplementationOnce(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				})
		);

		const config = createAlpacaConfig({
			apiKeyId: 'PKTEST',
			apiSecretKey: 'SECRET'
		})!;
		const clock = createAlpacaMarketClock({
			config,
			fetch: fetchImpl,
			now: () => nowMs,
			safetyTtlMs: 30_000
		});

		const p1 = clock.getClock();
		const p2 = clock.getClock();
		expect(fetchImpl).toHaveBeenCalledTimes(1);

		resolveFetch(
			jsonResponse({
				timestamp: '2025-01-21T16:00:00-05:00',
				is_open: true,
				next_open: '2025-01-22T09:30:00-05:00',
				next_close: '2025-01-21T16:00:00-05:00' // already in the past relative to nowMs
			})
		);

		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toEqual(r2);

		// Within 30s safety TTL: cached
		nowMs += 29_999;
		await clock.getClock();
		expect(fetchImpl).toHaveBeenCalledTimes(1);

		// At 30s safety TTL: re-fetches
		fetchImpl.mockResolvedValueOnce(
			jsonResponse({
				timestamp: '2025-01-21T16:00:35-05:00',
				is_open: false,
				next_open: '2025-01-22T09:30:00-05:00',
				next_close: '2025-01-22T16:00:00-05:00'
			})
		);
		nowMs += 1;
		const afterTtl = await clock.getClock();
		expect(afterTtl.isOpen).toBe(false);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it('does not cache failed clock requests and maps market status by open state and data feed', async () => {
		const fetchImpl = vi
			.fn<FetchFn>()
			.mockResolvedValueOnce(jsonResponse({ message: 'unauthorized' }, 401))
			.mockResolvedValueOnce(
				jsonResponse({
					timestamp: '2025-01-21T10:00:00-05:00',
					is_open: true,
					next_open: '2025-01-22T09:30:00-05:00',
					next_close: '2025-01-21T16:00:00-05:00'
				})
			);

		const config = createAlpacaConfig({
			apiKeyId: 'PKTEST',
			apiSecretKey: 'SECRET',
			dataFeed: 'delayed_sip'
		})!;
		const clock = createAlpacaMarketClock({
			config,
			fetch: fetchImpl,
			now: () => Date.parse('2025-01-21T10:00:00-05:00')
		});

		await expect(clock.getClock()).rejects.toThrow(/HTTP 401/);
		const recovered = await clock.getClock();
		expect(recovered.isOpen).toBe(true);
		expect(fetchImpl).toHaveBeenCalledTimes(2);

		expect(resolveAlpacaMarketStatus(false, 'delayed_sip')).toBe('market_closed');
		expect(resolveAlpacaMarketStatus(false, 'sip')).toBe('market_closed');
		expect(resolveAlpacaMarketStatus(false, 'iex')).toBe('market_closed');
		expect(resolveAlpacaMarketStatus(true, 'delayed_sip')).toBe('delayed');
		expect(resolveAlpacaMarketStatus(true, 'sip')).toBe('live');
		expect(resolveAlpacaMarketStatus(true, 'iex')).toBe('live');
	});
});
