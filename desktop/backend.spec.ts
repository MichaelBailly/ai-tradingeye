import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopBackend } from './backend.ts';
import { DEFAULT_DESKTOP_PREFERENCES } from '#lib/preferences/desktop.ts';

it('drains a held Settings write before allowing shutdown', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'backend-'));
	const gate = Promise.withResolvers<void>();
	const backend = createDesktopBackend({
		database: ':memory:',
		settingsFile: join(dir, 'preferences.json'),
		sendFrame() {},
		intercept: async (cmd, _args, run) => {
			if (cmd === 'save_preferences') await gate.promise;
			return run();
		}
	});
	try {
		const write = backend.command('save_preferences', {
			preferences: { ...DEFAULT_DESKTOP_PREFERENCES, lockAllDrawings: true }
		});
		let ready = false;
		const shutdown = backend.command('prepare_shutdown', {}).then((result) => {
			ready = true;
			return result;
		});
		await Promise.resolve();
		expect(ready).toBe(false);
		gate.resolve();
		await write;
		expect(await shutdown).toEqual({ state: 'ready' });
		expect((await backend.command('load_preferences', {})).preferences.lockAllDrawings).toBe(true);
	} finally {
		backend.close();
		rmSync(dir, { recursive: true });
	}
});

import { afterEach } from 'vitest';
import { DEFAULT_RECTANGLE_STYLE, type CreateDrawingInput } from '#lib/types/drawings.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { openDatabase } from './database.ts';
import type { LiveFrame } from '#lib/ipc/types.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});
function setup(network?: Parameters<typeof createDesktopBackend>[0]['network']) {
	const dir = mkdtempSync(join(tmpdir(), 'backend-'));
	const settingsFile = join(dir, 'preferences.json');
	const frames: LiveFrame[] = [];
	const db = openDatabase(':memory:');
	const backend = createDesktopBackend({
		database: db,
		settingsFile,
		sendFrame: (frame) => frames.push(frame),
		network
	});
	cleanups.push(() => {
		backend.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return { backend, settingsFile, frames, db };
}
it('round trips Drawings and individual Drawing Lock state through SQLite', async () => {
	const { backend } = setup();
	const input: CreateDrawingInput = {
		type: 'rectangle',
		instrument: 'KRAKEN:BTC/USD',
		points: [
			{ time: 100, price: 10 },
			{ time: 200, price: 20 }
		],
		style: DEFAULT_RECTANGLE_STYLE
	};
	const drawing = await backend.command('create_drawing', { input });
	expect(drawing.locked).toBe(false);
	const locked = await backend.command('update_drawing', {
		id: drawing.id,
		input: { locked: true }
	});
	expect(
		(await backend.command('list_drawings', { instrument: input.instrument })).drawings
	).toEqual([locked]);
	await backend.command('delete_drawing', { id: drawing.id });
	expect(
		(await backend.command('list_drawings', { instrument: input.instrument })).drawings
	).toEqual([]);
});
it('enforces Drawing Template names and revisions through real persistence', async () => {
	const { backend } = setup();
	const input = { type: 'rectangle' as const, name: ' Zone ', style: DEFAULT_RECTANGLE_STYLE };
	const template = await backend.command('create_drawing_template', { input });
	await expect(
		backend.command('create_drawing_template', { input: { ...input, name: 'zone' } })
	).rejects.toMatchObject({ code: 'template_name_conflict' });
	const renamed = await backend.command('rename_drawing_template', {
		id: template.id,
		name: 'Demand'
	});
	await expect(
		backend.command('delete_drawing_template', { id: template.id, revision: 1 })
	).rejects.toMatchObject({ code: 'template_revision_conflict' });
	const overwritten = await backend.command('overwrite_drawing_template', {
		id: template.id,
		revision: renamed.revision,
		style: DEFAULT_RECTANGLE_STYLE
	});
	expect(
		(await backend.command('list_drawing_templates', { type: 'rectangle' })).templates
	).toEqual([overwritten]);
	await backend.command('delete_drawing_template', {
		id: template.id,
		revision: overwritten.revision
	});
	expect(
		(await backend.command('list_drawing_templates', { type: 'rectangle' })).templates
	).toEqual([]);
});
it('preserves malformed Settings as a non-fatal warning and maps storage failures', async () => {
	const { backend, settingsFile } = setup();
	writeFileSync(settingsFile, 'broken');
	expect(await backend.command('load_preferences', {})).toMatchObject({
		warning: expect.any(String),
		preferences: { lockAllDrawings: false }
	});
	await expect(backend.command('delete_drawing', { id: 'missing' })).rejects.toMatchObject({
		code: 'not_found',
		message: 'Item no longer exists.'
	});
	rmSync(settingsFile);
	rmSync(join(settingsFile, '..'), { recursive: true });
	await expect(
		backend.command('save_preferences', { preferences: DEFAULT_DESKTOP_PREFERENCES })
	).rejects.toMatchObject({ code: 'storage_failure' });
});
it('applies and clears Data Provider credentials, expiring active Alpaca subscriptions', async () => {
	const socket = Object.assign(new EventTarget(), { readyState: 1, send() {}, close() {} });
	const { backend } = setup({
		fetch: () => Promise.resolve(Response.json({})),
		alpacaWebSocketFactory: () => socket
	});
	const input = {
		credentials: { keyId: 'key', secretKey: 'secret' },
		feed: 'iex' as const,
		paper: true
	};
	expect(await backend.command('test_provider_configuration', { input })).toEqual({ valid: true });
	expect(await backend.command('get_provider_configuration', {})).toMatchObject({
		alpaca: { configured: false }
	});
	await backend.command('apply_provider_configuration', { input });
	const subscription = { id: 'a', generation: 1 };
	await backend.command('subscribe_live', {
		instrument: 'NASDAQ:AAPL',
		timeframe: '1D',
		subscription
	});
	await backend.command('apply_provider_configuration', { input: { ...input, paper: false } });
	expect(await backend.command('ack_live', { subscription, sequence: 0 })).toEqual({
		state: 'expired'
	});
	const next = { id: 'b', generation: 2 };
	await backend.command('subscribe_live', {
		instrument: 'NASDAQ:AAPL',
		timeframe: '1D',
		subscription: next
	});
	expect(await backend.command('clear_provider_credentials', {})).toMatchObject({
		alpaca: { configured: false }
	});
	expect(await backend.command('ack_live', { subscription: next, sequence: 0 })).toEqual({
		state: 'expired'
	});
});
it('preserves Data Provider authentication errors', async () => {
	const { backend } = setup({ fetch: () => Promise.resolve(new Response(null, { status: 401 })) });
	await expect(
		backend.command('apply_provider_configuration', {
			input: { credentials: { keyId: 'bad', secretKey: 'bad' }, feed: 'iex', paper: true }
		})
	).rejects.toMatchObject({ code: 'provider_authentication_failed' });
});
it('backfills archive Candles and returns the reloaded series', async () => {
	const zip = readFileSync('desktop/fixtures/daily-zip64.zip');
	const request: typeof fetch = (input, init) => {
		const url = input instanceof Request ? input.url : input.toString();
		if (url.includes('support.'))
			return Promise.resolve(new Response('https://assets.kraken.com/Kraken_OHLCVT_Full.zip'));
		if (url.includes('AssetPairs'))
			return Promise.resolve(
				Response.json({
					error: [],
					result: {
						XXBTZUSD: { wsname: 'XBT/USD', altname: 'XBTUSD', pair_decimals: 2, lot_decimals: 8 }
					}
				})
			);
		if (url.includes('OHLC?'))
			return Promise.resolve(Response.json({ error: [], result: { XXBTZUSD: [], last: 1 } }));
		const headers = new Headers({ etag: '"v1"', 'content-length': String(zip.length) });
		if (init?.method === 'HEAD') return Promise.resolve(new Response(null, { headers }));
		const range = new Headers(init?.headers).get('range')!;
		const match = /bytes=(\d+)-(\d+)/.exec(range)!;
		headers.set('content-range', range.replace('=', ' ') + '/' + zip.length);
		return Promise.resolve(
			new Response(zip.subarray(Number(match[1]), Number(match[2]) + 1), { headers, status: 206 })
		);
	};
	const { backend } = setup({ fetch: request });
	const result = await backend.command('backfill_history', {
		jobId: 'history',
		instrument: 'KRAKEN:BTC/USD',
		timeframe: '1D'
	});
	expect(result.candles).toHaveLength(2);
	expect(
		(await backend.command('load_candles', { instrument: 'KRAKEN:BTC/USD', timeframe: '1D' }))
			.candles
	).toEqual(result.candles);
});
it.each(['cancel', 'reset'])('stops active archive requests on %s', async (mode) => {
	const started = Promise.withResolvers<void>();
	const { backend } = setup({
		fetch: (_input, init) =>
			new Promise((_resolve, reject) => {
				started.resolve();
				init?.signal?.addEventListener(
					'abort',
					() => reject(new DOMException('Aborted', 'AbortError')),
					{ once: true }
				);
			})
	});
	const task = backend.command('backfill_history', {
		jobId: 'cancel',
		instrument: 'KRAKEN:BTC/USD',
		timeframe: '1D'
	});
	const result = expect(task).rejects.toMatchObject({ code: 'storage_failure' });
	await started.promise;
	if (mode === 'reset') backend.reset();
	else await backend.command('cancel_history', { jobId: 'cancel' });
	await result;
});

it('normalizes SQLite failures in market commands to storage_failure', async () => {
	const { backend, db } = setup();
	db.exec('DROP TABLE candles; DROP TABLE instruments');
	await expect(
		backend.command('load_candles', { instrument: 'KRAKEN:BTC/USD', timeframe: '1D' })
	).rejects.toMatchObject({ code: 'storage_failure' });
	await expect(backend.command('list_instruments', {})).rejects.toMatchObject({
		code: 'storage_failure'
	});
});

it('reports unavailable cached Pairs without requesting Alpaca setup', async () => {
	const { backend, db } = setup();
	db.exec(
		"INSERT INTO candles(instrument,timeframe,open_time,open,high,low,close,volume,is_closed) VALUES('OTHER:BTC/USD','1D',0,1,1,1,1,0,1)"
	);
	const result = await backend.command('load_candles', {
		instrument: 'OTHER:BTC/USD',
		timeframe: '1D'
	});
	expect(result).toMatchObject({ stale: true, candles: [{ close: 1 }] });
	expect(result.error).not.toMatch(/alpaca/i);
});

function respondOkx(data: unknown) {
	return Promise.resolve(Response.json(data));
}
const hourly = { instrument: 'OKX:BTC/USDT', timeframe: '1H' } as const;
function okxRow(hour: number, close = '11') {
	return [String(hour * 3600000), '10', '12', '9', close, '7', '77', '77', '1'];
}
it('resumes OKX history at committed buckets, ignoring overlaps and retaining exhaustion across resets', async () => {
	const cursors: string[] = [];
	const { backend } = setup({
		fetch: (input) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (url.pathname.endsWith('/candles')) return respondOkx({ code: '0', data: [okxRow(4)] });
			const cursor = url.searchParams.get('after')!;
			cursors.push(cursor);
			return respondOkx({
				code: '0',
				data: cursor === '14400000' ? [okxRow(4, '10'), okxRow(3), okxRow(3), okxRow(2)] : []
			});
		}
	});
	await backend.command('load_candles', hourly);
	const page = await backend.command('backfill_history', {
		...hourly,
		jobId: 'first'
	});
	expect(page.candles.map((c) => c.openTime)).toEqual([7200, 10800]);
	for (const jobId of ['resume', 'done']) {
		backend.reset();
		const result = await backend.command('load_candles', hourly);
		expect(result.candles.map((c) => c.close)).toEqual([11, 11, 11]);
		expect((await backend.command('backfill_history', { ...hourly, jobId })).candles).toEqual([]);
	}
	expect(cursors).toEqual(['14400000', '7200000']);
});
it('retries throttled OKX history, leaving a duplicate-only page resumable', async () => {
	const pages = [
		{ code: '50011', data: [] },
		{ code: '0', data: [okxRow(4)] },
		{ code: '0', data: [okxRow(3)] }
	];
	const { backend } = setup({
		fetch: (input) =>
			respondOkx(
				new URL(input instanceof Request ? input.url : input).href.includes('history-candles')
					? pages.shift()
					: { code: '0', data: [okxRow(4)] }
			)
	});
	await backend.command('load_candles', hourly);
	await expect(
		backend.command('backfill_history', { ...hourly, jobId: 'stalled' })
	).rejects.toMatchObject({ code: 'provider_failure' });
	expect(
		(await backend.command('backfill_history', { ...hourly, jobId: 'resume' })).candles.map(
			(c) => c.openTime
		)
	).toEqual([10800]);
});

it('continues past history already supplied by a wider recent response after restart', async () => {
	let recent = [okxRow(4)];
	const cursors: string[] = [];
	const { backend } = setup({
		fetch: (input) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (url.pathname.endsWith('/candles')) return respondOkx({ code: '0', data: recent });
			cursors.push(url.searchParams.get('after')!);
			return respondOkx({ code: '0', data: cursors.length === 1 ? [okxRow(3)] : [] });
		}
	});
	await backend.command('load_candles', hourly);
	await backend.command('backfill_history', { ...hourly, jobId: 'first' });
	backend.reset();
	recent = [okxRow(4), okxRow(3), okxRow(2)];
	await backend.command('load_candles', hourly);
	await backend.command('backfill_history', { ...hourly, jobId: 'next' });
	expect(cursors).toEqual(['14400000', '7200000']);
});

it('switches OKX endpoints without credentials and restores only the chosen regional cache offline', async () => {
	let offline = false;
	const { backend } = setup({
		fetch: (input) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (offline) throw Error('offline');
			if (url.hostname === 'api.kraken.com')
				return Promise.resolve(Response.json({ error: [], result: {} }));
			const price = { 'openapi.okx.com': '10', 'eea.okx.com': '11', 'us.okx.com': '12' }[
				url.hostname
			];
			if (!price) throw Error(url.hostname);
			return Promise.resolve(
				Response.json({
					code: '0',
					data: url.pathname.endsWith('/instruments')
						? [
								{
									instType: 'SPOT',
									state: 'live',
									instId: 'BTC-EUR',
									baseCcy: 'BTC',
									quoteCcy: 'EUR',
									tickSz: price === '10' ? '0.01' : '0.1',
									lotSz: '1'
								}
							]
						: [['1704067200000', '10', '12', '9', price, '1', '1', '1', '1']]
				})
			);
		}
	});
	const load = () =>
		backend.command('load_candles', { instrument: 'OKX:BTC/EUR', timeframe: '1D' });
	expect(await backend.command('get_provider_configuration', {})).toMatchObject({
		okxRegion: 'global'
	});
	for (const [region, close, priceDecimals] of [
		['global', 10, 2],
		['eea', 11, 1],
		['us', 12, 1],
		['global', 10, 2],
		['eea', 11, 1]
	] as const) {
		await backend.command('set_okx_region', { region });
		expect((await backend.command('list_instruments', {})).instruments).toMatchObject([
			{ priceDecimals }
		]);
		expect(await load()).toMatchObject({ candles: [{ close }], stale: offline, priceDecimals });
		if (region === 'us') offline = true;
	}
});

it('cancels obsolete OKX reads and refreshes Global even after a quick round trip', async () => {
	const catalogStarted = Promise.withResolvers<void>();
	const delayed = Promise.withResolvers<void>();
	const signals: AbortSignal[] = [];
	let wait = true;
	let refreshes = 0;
	const { backend } = setup({
		fetch: (input, init) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (url.hostname === 'api.kraken.com')
				return Promise.resolve(Response.json({ error: [], result: {} }));
			if (wait) {
				if (init?.signal) signals.push(init.signal);
				if (url.pathname.endsWith('/instruments')) catalogStarted.resolve();
				return delayed.promise.then(() =>
					Response.json({
						code: '0',
						data: url.pathname.endsWith('/instruments')
							? [
									{
										instType: 'SPOT',
										state: 'live',
										instId: 'BTC-EUR',
										baseCcy: 'BTC',
										quoteCcy: 'EUR',
										tickSz: '0.001',
										lotSz: '1'
									}
								]
							: [['1704067200000', '10', '12', '9', '11', '1', '1', '1', '1']]
					})
				);
			}
			refreshes++;
			return Promise.resolve(
				Response.json({
					code: '0',
					data: [
						{
							instType: 'SPOT',
							state: 'live',
							instId: 'BTC-EUR',
							baseCcy: 'BTC',
							quoteCcy: 'EUR',
							tickSz: '0.01',
							lotSz: '1'
						}
					]
				})
			);
		}
	});
	const catalog = backend.command('list_instruments', {});
	const recent = backend.command('load_candles', { instrument: 'OKX:BTC/EUR', timeframe: '1D' });
	await catalogStarted.promise;
	await backend.command('set_okx_region', { region: 'eea' });
	await backend.command('set_okx_region', { region: 'global' });
	wait = false;
	delayed.resolve();
	await expect(catalog).rejects.toMatchObject({ code: 'provider_failure' });
	await expect(recent).rejects.toMatchObject({ code: 'provider_failure' });
	expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
	await backend.command('list_instruments', {});
	await backend.command('set_okx_region', { region: 'eea' });
	await backend.command('set_okx_region', { region: 'global' });
	await backend.command('list_instruments', {});
	expect(refreshes).toBe(2);
});

it('stops OKX history retries when a throttled response arrives after a regional round trip', async () => {
	const started = Promise.withResolvers<void>();
	const delayed = Promise.withResolvers<Response>();
	const historyHosts: string[] = [];
	const { backend } = setup({
		fetch: (input) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (url.pathname.endsWith('/candles')) return respondOkx({ code: '0', data: [okxRow(4)] });
			historyHosts.push(url.host);
			started.resolve();
			return historyHosts.length === 1
				? delayed.promise
				: respondOkx({ code: '0', data: [okxRow(3)] });
		}
	});
	await backend.command('load_candles', hourly);
	const obsolete = backend.command('backfill_history', { ...hourly, jobId: 'old' });
	await started.promise;
	await backend.command('set_okx_region', { region: 'eea' });
	await backend.command('set_okx_region', { region: 'global' });
	delayed.resolve(Response.json({ code: '50011', data: [] }));
	await expect(obsolete).rejects.toMatchObject({ code: 'provider_failure' });
	expect(historyHosts).toEqual(['openapi.okx.com']);
	const resumed = await backend.command('backfill_history', { ...hourly, jobId: 'new' });
	expect(resumed.candles.map((c) => c.openTime)).toEqual([10800]);
});

import { createIpcMarketData } from '#lib/ipc/client.ts';
it('cancels a superseded OKX gap repair before a late page can change saved history', async () => {
	const page = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<AbortSignal | null | undefined>();
	let recent = 0;
	const { backend } = setup({
		fetch: (input, init) => {
			if (
				new URL(input instanceof Request ? input.url : input).pathname.includes('history-candles')
			) {
				started.resolve(init?.signal);
				return page.promise;
			}
			return respondOkx({ code: '0', data: [okxRow(++recent === 1 ? 1 : 4)] });
		}
	});
	const client = createIpcMarketData(backend.command);
	await backend.command('load_candles', hourly);
	const controller = new AbortController();
	const pending = client.loadCandles(hourly, controller.signal);
	const signal = await started.promise;
	controller.abort();
	page.resolve(Response.json({ code: '0', data: [okxRow(3), okxRow(2), okxRow(1)] }));
	await pending.catch(() => {});
	expect(signal?.aborted).toBe(true);
	const saved = await backend.command('load_candles', { ...hourly, cachedOnly: true });
	expect(saved.candles.map((c) => c.openTime)).toEqual([3600]);
});

it('restores a delisted Pair’s only live snapshot and precision offline', async () => {
	const socket = Object.assign(new EventTarget(), { readyState: 1, send() {}, close() {} });
	const pair = {
		instType: 'SPOT',
		state: 'live',
		instId: 'Btc-USDT',
		baseCcy: 'BTC',
		quoteCcy: 'USDT',
		tickSz: '0.25',
		lotSz: '0.001'
	};
	let requests = 0;
	const { backend } = setup({
		okxWebSocketFactory: () => socket,
		fetch: () => respondOkx({ code: '0', data: ++requests === 1 ? [pair] : [] })
	});
	await backend.command('list_instruments', { provider: 'okx' });
	await backend.command('subscribe_live', {
		...hourly,
		subscription: { id: 'live', generation: 1 }
	});
	const row = okxRow(2);
	row[8] = '0';
	socket.dispatchEvent(
		new MessageEvent('message', {
			data: JSON.stringify({ arg: { channel: 'candle1H', instId: pair.instId }, data: [row] })
		})
	);
	backend.reset();
	expect((await backend.command('list_instruments', { provider: 'okx' })).instruments).toEqual([]);
	backend.reset();
	expect(await backend.command('load_candles', { ...hourly, cachedOnly: true })).toMatchObject({
		stale: true,
		priceDecimals: 2,
		volumeDecimals: 3,
		candles: [{ openTime: 7200, isClosed: false, close: 11 }]
	});
	expect(requests).toBe(2);
});
