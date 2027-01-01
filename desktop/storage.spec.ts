import { DatabaseSync } from 'node:sqlite';
import { providers, loadPreferences, savePreferences } from './settings.ts';
import { DEFAULT_DESKTOP_PREFERENCES } from '#lib/preferences/desktop.ts';
import { it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, transaction } from './database.ts';
import { createDrawings } from './drawings.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_HORIZONTAL_LINE_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE
} from '#lib/types/drawings.ts';
import { importHistory, dailyRows } from './zip.ts';
it('rolls back writes, upgrades legacy weeks and refuses newer schemas', () => {
	const dir = mkdtempSync(join(tmpdir(), 'migration-'));
	const file = join(dir, 'test.db');
	try {
		const db = openDatabase(file);
		expect(() =>
			transaction(db, () => {
				db.exec('DROP TABLE candles');
				throw new Error('rollback');
			})
		).toThrow('rollback');
		db.exec(
			"INSERT INTO candles(instrument,timeframe,open_time,open,high,low,close,volume,is_closed) VALUES('KRAKEN:BTC/USD','1W',0,1,1,1,1,0,1),('NASDAQ:AAPL','1W',0,1,1,1,1,0,1);DROP TABLE okx_history;ALTER TABLE instruments DROP COLUMN tick_size;ALTER TABLE drawings DROP COLUMN locked;DROP TABLE archive_state;DROP TABLE archive_coverage;PRAGMA user_version=1"
		);
		db.close();
		const upgraded = openDatabase(file);
		expect(upgraded.prepare('SELECT instrument FROM candles').all()).toEqual([
			{ instrument: 'NASDAQ:AAPL' }
		]);
		upgraded.exec('PRAGMA user_version=100');
		upgraded.close();
		expect(() => openDatabase(file)).toThrow('newer');
	} finally {
		rmSync(dir, { recursive: true });
	}
});
it('enforces normalized names and revision predicates', () => {
	const db = openDatabase(':memory:');
	const input = { type: 'rectangle' as const, name: ' Zone ', style: DEFAULT_RECTANGLE_STYLE };
	const { id } = createDrawings(db).createTemplate({ input }) as { id: string };
	expect(() => createDrawings(db).createTemplate({ input: { ...input, name: 'zone' } })).toThrow(
		/already exists/
	);
	expect(createDrawings(db).renameTemplate({ id, name: 'Demand' })).toMatchObject({
		revision: 2
	});
	for (const command of ['overwriteTemplate', 'deleteTemplate'] as const)
		expect(() => createDrawings(db)[command]({ id, revision: 1, style: input.style })).toThrow(
			/changed/
		);
	expect(createDrawings(db).deleteTemplate({ id, revision: 2 })).toBeNull();
	db.close();
});
it('rejects invalid archive data', () => {
	for (const line of [
		'0,1,1,1,1,-1,1',
		'1,1,1,1,1,1,1',
		'0,1,1,2,1,0,1',
		'0,1,1,1,1,0,1\n0,1,1,1,1,0,1'
	])
		expect(() => dailyRows(line, 0, 86400)).toThrow();
});
it.each(['ok', 'changed', 'whole', 'corrupt'])(
	'selects ZIP64 daily members across multipart ranges (%s)',
	async (mode) => {
		const db = openDatabase(':memory:');
		const zip = readFileSync('desktop/fixtures/daily-zip64.zip');
		if (mode === 'corrupt') zip[50] ^= 32;
		const parts = [zip.subarray(0, 55), zip.subarray(55)];
		const fetcher: typeof fetch = (url, init) => {
			const path = url instanceof Request ? url.url : url.toString();
			if (path.includes('support.'))
				return Promise.resolve(
					new Response(
						parts
							.map((_, i) => 'https://assets.kraken.com/Kraken_OHLCVT_Full.zip.part' + i)
							.join(' ')
					)
				);
			if (path.includes('AssetPairs'))
				return Promise.resolve(Response.json({ result: { XXBTZUSD: { wsname: 'XBT/USD' } } }));
			const part = parts[Number(path.at(-1))];
			const headers = new Headers({ etag: '"v1"', 'content-length': String(part.length) });
			if (init?.method === 'HEAD') return Promise.resolve(new Response(null, { headers }));
			const range = new Headers(init?.headers).get('range') ?? '';
			headers.set('content-range', range.replace('=', ' ') + '/' + part.length);
			if (mode === 'changed') headers.set('etag', '"v2"');
			return Promise.resolve(new Response(part, { headers, status: mode === 'whole' ? 200 : 206 }));
		};
		const task = importHistory(db, fetcher, new AbortController().signal, 'KRAKEN:BTC/USD');
		if (mode === 'ok') await task;
		else await expect(task).rejects.toThrow();
		expect(db.prepare('SELECT * FROM candles').all()).toHaveLength(mode === 'ok' ? 2 : 0);
		expect(db.prepare('SELECT * FROM archive_coverage').all()).toHaveLength(mode === 'ok' ? 1 : 0);
		db.close();
	}
);

it('restores versioned preferences, excludes secrets and preserves the previous file on invalid writes', () => {
	const directory = mkdtempSync(join(tmpdir(), 'preferences-'));
	const file = join(directory, 'preferences.json');
	try {
		const prefs = structuredClone(DEFAULT_DESKTOP_PREFERENCES);
		prefs.timezone = 'utc';
		savePreferences(file, { ...prefs, secretKey: 'private' });
		expect(readFileSync(file, 'utf8')).not.toContain('private');
		expect(() => savePreferences(file, { ...prefs, rsiPaneHeight: 100 })).toThrow(
			'Invalid chart settings'
		);
		expect(loadPreferences(file)).toEqual({ preferences: prefs, warning: null });
	} finally {
		rmSync(directory, { recursive: true });
	}
});

it('persists and canonicalizes resolved Chart Expression selections while rejecting unqualified or invalid expressions', () => {
	const directory = mkdtempSync(join(tmpdir(), 'expr-preferences-'));
	const file = join(directory, 'preferences.json');
	try {
		const prefs = structuredClone(DEFAULT_DESKTOP_PREFERENCES);

		// Cosmetic variations (case, spacing, redundant parens) normalize to canonical structure
		savePreferences(file, {
			...prefs,
			instrument: '((okx:btc/usdt  *  3) / 2)',
			timeframe: '4H'
		});
		expect(loadPreferences(file)).toEqual({
			preferences: {
				...prefs,
				instrument: 'OKX:BTC/USDT * 3 / 2',
				timeframe: '4H'
			},
			warning: null
		});
		expect(readFileSync(file, 'utf8')).toContain('"instrument":"OKX:BTC/USDT * 3 / 2"');

		// Meaningful grouping is preserved distinctly from left-associative grouping
		savePreferences(file, {
			...prefs,
			instrument: 'OKX:BTC/USDT * (3 / 2)',
			timeframe: '1W'
		});
		expect(loadPreferences(file).preferences).toMatchObject({
			instrument: 'OKX:BTC/USDT * (3 / 2)',
			timeframe: '1W'
		});

		// Unqualified, constant-only, and divide-by-zero expressions are rejected without clobbering disk
		for (const invalid of ['BTCUSD * 3 / 2', 'BTC/USDT * 2', '3 * 2', 'KRAKEN:BTC/USD / 0']) {
			expect(() => savePreferences(file, { ...prefs, instrument: invalid })).toThrow(
				'Invalid preferences'
			);
		}
		expect(loadPreferences(file).preferences).toMatchObject({
			instrument: 'OKX:BTC/USDT * (3 / 2)',
			timeframe: '1W'
		});

		// Switching back to an ordinary Instrument persists cleanly
		savePreferences(file, {
			...prefs,
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1D'
		});
		expect(loadPreferences(file).preferences).toMatchObject({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1D'
		});
	} finally {
		rmSync(directory, { recursive: true });
	}
});

it('round trips Drawing Lock and rejects invalid lock values', () => {
	const db = openDatabase(':memory:');
	try {
		const input: import('#lib/types/drawings.ts').CreateDrawingInput = {
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle' as const,
			points: [
				{ time: 100, price: 10 },
				{ time: 200, price: 20 }
			],
			style: DEFAULT_RECTANGLE_STYLE
		};
		const saved = createDrawings(db).createDrawing({ input }) as { id: string };
		expect(saved).toMatchObject({ locked: false });
		expect(
			createDrawings(db).updateDrawing({ id: saved.id, input: { locked: true } })
		).toMatchObject({ locked: true });
		expect(createDrawings(db).listDrawings({ instrument: input.instrument })).toMatchObject({
			drawings: [{ locked: true }]
		});
		expect(() =>
			createDrawings(db).updateDrawing({ id: saved.id, input: { locked: 'yes' as never } })
		).toThrow(/boolean/);
		expect(() =>
			createDrawings(db).createDrawing({ input: { ...input, locked: 1 as never } })
		).toThrow(/boolean/);
	} finally {
		db.close();
	}
});

it('migrates existing Drawings as unlocked and preserves locks across database reopen', () => {
	const dir = mkdtempSync(join(tmpdir(), 'drawing-lock-'));
	const file = join(dir, 'test.db');
	const input: import('#lib/types/drawings.ts').CreateDrawingInput = {
		instrument: 'KRAKEN:BTC/USD',
		type: 'rectangle' as const,
		points: [
			{ time: 100, price: 10 },
			{ time: 200, price: 20 }
		],
		style: DEFAULT_RECTANGLE_STYLE
	};
	try {
		const db = openDatabase(file);
		const saved = createDrawings(db).createDrawing({ input }) as { id: string };
		db.exec(
			'DROP TABLE okx_history;ALTER TABLE instruments DROP COLUMN tick_size;ALTER TABLE drawings DROP COLUMN locked;PRAGMA user_version=3'
		);
		db.close();
		const upgraded = openDatabase(file);
		expect(createDrawings(upgraded).listDrawings({ instrument: input.instrument })).toMatchObject({
			drawings: [{ locked: false }]
		});
		createDrawings(upgraded).updateDrawing({ id: saved.id, input: { locked: true } });
		upgraded.close();
		const reopened = openDatabase(file);
		try {
			expect(createDrawings(reopened).listDrawings({ instrument: input.instrument })).toMatchObject(
				{
					drawings: [{ locked: true }]
				}
			);
		} finally {
			reopened.close();
		}
	} finally {
		rmSync(dir, { recursive: true });
	}
});

it('defaults legacy Lock All Drawings preferences safely and persists the toggle', () => {
	const dir = mkdtempSync(join(tmpdir(), 'lock-prefs-'));
	const file = join(dir, 'preferences.json');
	try {
		const legacy = { ...DEFAULT_DESKTOP_PREFERENCES } as Partial<
			typeof DEFAULT_DESKTOP_PREFERENCES
		>;
		delete legacy.lockAllDrawings;
		savePreferences(file, legacy);
		expect(loadPreferences(file).preferences.lockAllDrawings).toBe(false);
		savePreferences(file, { ...DEFAULT_DESKTOP_PREFERENCES, lockAllDrawings: true });
		expect(loadPreferences(file).preferences.lockAllDrawings).toBe(true);
		savePreferences(file, { ...DEFAULT_DESKTOP_PREFERENCES, lockAllDrawings: 'bad' });
		expect(loadPreferences(file).preferences.lockAllDrawings).toBe(false);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

it('round-trips 1-point Horizontal Line Drawings and Drawing Templates in SQLite', () => {
	const db = openDatabase(':memory:');
	try {
		const drawings = createDrawings(db);
		const created = drawings.createDrawing({
			input: {
				instrument: 'KRAKEN:BTC/USD',
				type: 'horizontal_line',
				points: [{ time: 1704067200, price: 42500.5 }],
				style: { ...DEFAULT_HORIZONTAL_LINE_STYLE, color: '#ff9800', showPriceLabel: true }
			}
		});
		expect(created).toMatchObject({
			type: 'horizontal_line',
			points: [{ time: 1704067200, price: 42500.5 }],
			style: { color: '#ff9800', showPriceLabel: true }
		});

		const updated = drawings.updateDrawing({
			id: created.id,
			input: {
				points: [{ time: 1704067200, price: 43000 }],
				style: { ...DEFAULT_HORIZONTAL_LINE_STYLE, color: '#ff9800', showPriceLabel: false }
			}
		});
		expect(updated).toMatchObject({
			points: [{ time: 1704067200, price: 43000 }],
			style: { showPriceLabel: false }
		});
		expect(drawings.listDrawings({ instrument: 'KRAKEN:BTC/USD' }).drawings).toEqual([updated]);

		const tpl = drawings.createTemplate({
			input: {
				type: 'horizontal_line',
				name: 'Key Level',
				style: {
					color: '#26a69a',
					opacity: 0.9,
					lineWidth: 2,
					lineStyle: 'dashed',
					showPriceLabel: false
				}
			}
		});
		expect(drawings.listTemplates({ type: 'horizontal_line' }).templates).toEqual([tpl]);

		drawings.deleteDrawing({ id: created.id });
		expect(drawings.listDrawings({ instrument: 'KRAKEN:BTC/USD' }).drawings).toEqual([]);
	} finally {
		db.close();
	}
});

it('invalidates only Alpaca Stock history on a feed change, even without a catalog', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'feed-'));
	const file = join(dir, 'market.db');
	const db = openDatabase(file);
	try {
		const seed = db.prepare(
			"INSERT INTO candles(instrument,timeframe,open_time,open,high,low,close,volume,is_closed) VALUES(?,'1D',0,1,1,1,1,0,1)"
		);
		for (const instrument of ['KRAKEN:BTC/USD', 'OTHER:BTC/USD', 'NASDAQ:AAPL', 'NYSE:BRK.B'])
			seed.run(instrument);
		const settings = providers(db, () => Promise.resolve(Response.json({})));
		await settings.apply(
			{
				credentials: { keyId: 'key', secretKey: 'secret' },
				feed: 'iex',
				paper: true
			},
			false
		);
		settings.clear();
		db.close();
		const reopened = openDatabase(file);
		try {
			expect(reopened.prepare('SELECT instrument FROM candles ORDER BY instrument').all()).toEqual([
				{ instrument: 'KRAKEN:BTC/USD' },
				{ instrument: 'OTHER:BTC/USD' }
			]);
		} finally {
			reopened.close();
		}
	} finally {
		if (db.isOpen) db.close();
		rmSync(dir, { recursive: true });
	}
});

it('preserves pre-region catalog precision and Candle prices as Global on upgrade', () => {
	const dir = mkdtempSync(join(tmpdir(), 'okx-upgrade-'));
	const file = join(dir, 'market.db');
	try {
		const legacy = new DatabaseSync(file);
		legacy.exec(`
PRAGMA user_version=5;
CREATE TABLE instruments(id TEXT PRIMARY KEY,provider,asset_class,exchange,symbol,display_name,base,quote,wire_symbol,price_decimals,volume_decimals,updated_at,tick_size);
CREATE TABLE candles(instrument,timeframe,open_time,open,high,low,close,volume,is_closed);
INSERT INTO instruments VALUES('OKX:BTC/EUR','okx','crypto','OKX','BTC/EUR','BTC/EUR','BTC','EUR','BTC-EUR',2,8,42,'0.25');
INSERT INTO candles(instrument,timeframe,open_time,open,high,low,close,volume,is_closed) VALUES('OKX:BTC/EUR','1D',0,10,12,9,11,7,1);
`);
		legacy.close();
		const db = openDatabase(file);
		try {
			expect(db.prepare('SELECT region,wire_symbol,tick_size FROM instruments').get()).toEqual({
				region: 'global',
				wire_symbol: 'BTC-EUR',
				tick_size: '0.25'
			});
			expect(db.prepare('SELECT region,close FROM candles').get()).toEqual({
				region: 'global',
				close: 11
			});
		} finally {
			db.close();
		}
	} finally {
		rmSync(dir, { recursive: true });
	}
});

it('persists Drawings by canonical Chart Expression identity, isolates distinct expressions and ordinary Instruments, and survives reopen', () => {
	const dir = mkdtempSync(join(tmpdir(), 'expr-drawings-'));
	const file = join(dir, 'drawings.db');
	try {
		const db = openDatabase(file);
		const drawings = createDrawings(db);

		const createdExpr = drawings.createDrawing({
			input: {
				instrument: '((okx:btc/usdt  *  3) / 2)',
				type: 'horizontal_line',
				points: [{ time: 1_704_067_200, price: 80_000 }],
				style: DEFAULT_HORIZONTAL_LINE_STYLE
			}
		});
		expect(createdExpr.instrument).toBe('OKX:BTC/USDT * 3 / 2');

		// Cosmetic variations (case, spacing, redundant parens, delimiter) share Drawings
		for (const equivalent of [
			'OKX:BTC/USDT * 3 / 2',
			'okx:btc/usdt*3/2',
			'((OKX:BTC/USDT * 3) / 2)',
			'OKX:BTC-USDT * 3 / 2'
		]) {
			const listed = drawings.listDrawings({ instrument: equivalent });
			expect(listed.instrument).toBe('OKX:BTC/USDT * 3 / 2');
			expect(listed.drawings).toHaveLength(1);
			expect(listed.drawings[0].id).toBe(createdExpr.id);
		}

		// Ordinary Instrument, meaningful grouping, operand order, reciprocal rewrite, and Exchange change isolate Drawings
		for (const distinct of [
			'OKX:BTC/USDT',
			'OKX:BTC/USDT * (3 / 2)',
			'3 * OKX:BTC/USDT / 2',
			'OKX:BTC/USDT * 3 * (1 / 2)',
			'KRAKEN:BTC/USDT * 3 / 2'
		]) {
			expect(drawings.listDrawings({ instrument: distinct }).drawings).toEqual([]);
		}

		// Reversed ratios and algebraic rewrites own separate Drawings
		const ratioForward = drawings.createDrawing({
			input: {
				instrument: 'NASDAQ:AAPL / NASDAQ:NVDA',
				type: 'horizontal_line',
				points: [{ time: 1_704_067_200, price: 2 }],
				style: DEFAULT_HORIZONTAL_LINE_STYLE
			}
		});
		expect(drawings.listDrawings({ instrument: 'NASDAQ:NVDA / NASDAQ:AAPL' }).drawings).toEqual([]);
		expect(
			drawings.listDrawings({ instrument: 'NASDAQ:AAPL * (1 / NASDAQ:NVDA)' }).drawings
		).toEqual([]);
		expect(drawings.listDrawings({ instrument: '(nasdaq:aapl/nasdaq:nvda)' }).drawings).toEqual([
			expect.objectContaining({ id: ratioForward.id })
		]);

		// Ordinary Instrument Drawings remain isolated from Chart Expression Drawings
		const createdPlain = drawings.createDrawing({
			input: {
				instrument: 'okx:btc-usdt',
				type: 'horizontal_line',
				points: [{ time: 1_704_067_200, price: 50_000 }],
				style: DEFAULT_HORIZONTAL_LINE_STYLE
			}
		});
		expect(createdPlain.instrument).toBe('OKX:BTC/USDT');
		expect(drawings.listDrawings({ instrument: 'OKX:BTC/USDT' }).drawings).toEqual([
			expect.objectContaining({ id: createdPlain.id })
		]);
		expect(drawings.listDrawings({ instrument: 'OKX:BTC/USDT * 3 / 2' }).drawings).toEqual([
			expect.objectContaining({ id: createdExpr.id })
		]);

		// Reject unqualified, constant-only, and divide-by-zero keys
		for (const invalid of ['BTCUSD * 3 / 2', '3 * 2', 'KRAKEN:BTC/USD / 0', 'not valid']) {
			expect(() => drawings.listDrawings({ instrument: invalid })).toThrow();
			expect(() =>
				drawings.createDrawing({
					input: {
						instrument: invalid,
						type: 'horizontal_line',
						points: [{ time: 1_704_067_200, price: 100 }],
						style: DEFAULT_HORIZONTAL_LINE_STYLE
					}
				})
			).toThrow();
		}

		db.close();

		// Reopen database and verify persisted ownership
		const reopened = openDatabase(file);
		try {
			const reopenedDrawings = createDrawings(reopened);
			expect(
				reopenedDrawings.listDrawings({ instrument: 'OKX:BTC/USDT * 3 / 2' }).drawings
			).toEqual([
				expect.objectContaining({ id: createdExpr.id, instrument: 'OKX:BTC/USDT * 3 / 2' })
			]);
			expect(reopenedDrawings.listDrawings({ instrument: 'OKX:BTC/USDT' }).drawings).toEqual([
				expect.objectContaining({ id: createdPlain.id, instrument: 'OKX:BTC/USDT' })
			]);
			expect(
				reopenedDrawings.listDrawings({ instrument: 'NASDAQ:AAPL / NASDAQ:NVDA' }).drawings
			).toEqual([
				expect.objectContaining({ id: ratioForward.id, instrument: 'NASDAQ:AAPL / NASDAQ:NVDA' })
			]);
		} finally {
			reopened.close();
		}
	} finally {
		rmSync(dir, { recursive: true });
	}
});

it('enforces expression complexity limits at preferences and drawings persistence boundaries', () => {
	const dir = mkdtempSync(join(tmpdir(), 'expr-limits-'));
	const prefsFile = join(dir, 'preferences.json');
	const db = openDatabase(':memory:');
	try {
		const drawings = createDrawings(db);

		const tenInstruments = [
			'KRAKEN:BTC/USD',
			'KRAKEN:BTC/USDT',
			'OKX:BTC/USDT',
			'KRAKEN:ETH/USD',
			'NASDAQ:AAPL',
			'NASDAQ:NVDA',
			'NYSE:BRK.B',
			'NASDAQ:MSFT',
			'NASDAQ:GOOG',
			'NASDAQ:AMZN'
		];
		const tenExpr = tenInstruments.join(' + ');
		const elevenExpr = `${tenExpr} + NASDAQ:META`;
		const depth16 = `${'('.repeat(16)}KRAKEN:BTC/USD * 2${')'.repeat(16)}`;
		const depth17 = `${'('.repeat(17)}KRAKEN:BTC/USD * 2${')'.repeat(17)}`;
		// Canonical form of a 512-char unqualified draft ("BTCUSD + 100" + " + 1".repeat(125))
		const valid512Canonical = `KRAKEN:BTC/USD + 100${' + 1'.repeat(125)}`;
		// Over-limit canonical (> 512 even in compact form)
		const over512Canonical = `KRAKEN:BTC/USD + 1000${' + 1'.repeat(125)}`;

		// Preferences accept at exact limits
		for (const accepted of [tenExpr, depth16, valid512Canonical]) {
			savePreferences(prefsFile, { ...DEFAULT_DESKTOP_PREFERENCES, instrument: accepted });
			const loaded = loadPreferences(prefsFile);
			expect(loaded.warning).toBeNull();
			expect(loaded.preferences.instrument).toBe(
				accepted === depth16 ? 'KRAKEN:BTC/USD * 2' : accepted
			);
		}

		// Preferences reject one above each limit
		for (const rejected of [elevenExpr, depth17, over512Canonical]) {
			expect(() =>
				savePreferences(prefsFile, { ...DEFAULT_DESKTOP_PREFERENCES, instrument: rejected })
			).toThrow('Invalid preferences.');
		}

		// Drawings accept at exact limits and reject one above each limit
		const created = drawings.createDrawing({
			input: {
				instrument: tenExpr,
				type: 'horizontal_line',
				points: [{ time: 1704067200, price: 100 }],
				style: DEFAULT_HORIZONTAL_LINE_STYLE
			}
		});
		expect(drawings.listDrawings({ instrument: tenExpr }).drawings).toEqual([created]);
		expect(drawings.listDrawings({ instrument: valid512Canonical }).drawings).toEqual([]);

		for (const rejected of [elevenExpr, depth17, over512Canonical]) {
			expect(() => drawings.listDrawings({ instrument: rejected })).toThrow(
				'Invalid drawing request.'
			);
			expect(() =>
				drawings.createDrawing({
					input: {
						instrument: rejected,
						type: 'horizontal_line',
						points: [{ time: 1704067200, price: 100 }],
						style: DEFAULT_HORIZONTAL_LINE_STYLE
					}
				})
			).toThrow();
		}
	} finally {
		db.close();
		rmSync(dir, { recursive: true });
	}
});

it('creates, updates, and persists Drawings with zero, negative, and cross-zero prices across reopen', () => {
	const dir = mkdtempSync(join(tmpdir(), 'signed-drawings-'));
	const file = join(dir, 'test.db');
	const instrument = 'NASDAQ:AAPL - NASDAQ:NVDA';
	try {
		const db = openDatabase(file);
		const drawings = createDrawings(db);

		const hlineZero = drawings.createDrawing({
			input: {
				instrument,
				type: 'horizontal_line',
				points: [{ time: 1_704_067_200, price: 0 }],
				style: DEFAULT_HORIZONTAL_LINE_STYLE
			}
		});
		const hlineNeg = drawings.createDrawing({
			input: {
				instrument,
				type: 'horizontal_line',
				points: [{ time: 1_704_067_200, price: -42.75 }],
				style: DEFAULT_HORIZONTAL_LINE_STYLE
			}
		});
		const rectCrossZero = drawings.createDrawing({
			input: {
				instrument,
				type: 'rectangle',
				points: [
					{ time: 1_704_067_200, price: -25.5 },
					{ time: 1_704_153_600, price: 15.25 }
				],
				style: DEFAULT_RECTANGLE_STYLE
			}
		});
		const rayNeg = drawings.createDrawing({
			input: {
				instrument,
				type: 'ray',
				points: [
					{ time: 1_704_067_200, price: -100 },
					{ time: 1_704_153_600, price: 0 }
				],
				style: DEFAULT_RAY_STYLE
			}
		});
		const fibCrossZero = drawings.createDrawing({
			input: {
				instrument,
				type: 'fibonacci_retracement',
				points: [
					{ time: 1_704_067_200, price: -50 },
					{ time: 1_704_153_600, price: 50 }
				],
				style: DEFAULT_FIBONACCI_RETRACEMENT_STYLE
			}
		});

		// Update a Drawing to negative and zero coordinates
		const updatedRect = drawings.updateDrawing({
			id: rectCrossZero.id,
			input: {
				points: [
					{ time: 1_704_067_200, price: -60 },
					{ time: 1_704_153_600, price: 0 }
				]
			}
		});
		expect(updatedRect.points).toEqual([
			{ time: 1_704_067_200, price: -60 },
			{ time: 1_704_153_600, price: 0 }
		]);

		// Non-finite prices are still rejected
		for (const badPrice of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			expect(() =>
				drawings.createDrawing({
					input: {
						instrument,
						type: 'horizontal_line',
						points: [{ time: 1_704_067_200, price: badPrice }],
						style: DEFAULT_HORIZONTAL_LINE_STYLE
					}
				})
			).toThrow(/finite/i);
		}

		db.close();

		const reopened = openDatabase(file);
		try {
			const loaded = createDrawings(reopened).listDrawings({ instrument }).drawings;
			expect(loaded).toHaveLength(5);
			expect(loaded).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: hlineZero.id,
						points: [{ time: 1_704_067_200, price: 0 }]
					}),
					expect.objectContaining({
						id: hlineNeg.id,
						points: [{ time: 1_704_067_200, price: -42.75 }]
					}),
					expect.objectContaining({
						id: rectCrossZero.id,
						points: [
							{ time: 1_704_067_200, price: -60 },
							{ time: 1_704_153_600, price: 0 }
						]
					}),
					expect.objectContaining({
						id: rayNeg.id,
						points: [
							{ time: 1_704_067_200, price: -100 },
							{ time: 1_704_153_600, price: 0 }
						]
					}),
					expect.objectContaining({
						id: fibCrossZero.id,
						points: [
							{ time: 1_704_067_200, price: -50 },
							{ time: 1_704_153_600, price: 50 }
						]
					})
				])
			);
		} finally {
			reopened.close();
		}
	} finally {
		rmSync(dir, { recursive: true });
	}
});
