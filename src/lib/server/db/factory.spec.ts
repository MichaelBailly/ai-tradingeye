import Database from 'better-sqlite3';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createDb } from './factory';

const directories: string[] = [];
const clients: Database.Database[] = [];

afterEach(() => {
	for (const client of clients.splice(0)) if (client.open) client.close();
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

it.each([false, true])(
	'upgrades a persisted pair database (partial initialization: %s) and preserves data across restarts',
	(partiallyInitialized) => {
		const directory = mkdtempSync(join(tmpdir(), 'tradingeye-db-'));
		directories.push(directory);
		const path = join(directory, 'legacy.db');
		const legacy = new Database(path);
		clients.push(legacy);
		legacy.exec(readFileSync(new URL('./fixtures/legacy-schema.sql', import.meta.url), 'utf8'));
		legacy.exec(`
		INSERT INTO pairs VALUES ('BTC/USD', 'BTC/USD', 'BTC', 'USD', 'BTC/USD', 1, 8, 100);
		INSERT INTO candles VALUES ('BTC/USD', '1D', 100, 1, 3, 1, 2, 5, 1);
		INSERT INTO drawings VALUES ('drawing', 'BTC/USD', 'rectangle', '[]', '{}', 100, 200);
		INSERT INTO drawing_templates VALUES ('template', 'rectangle', 'Saved', 'saved', '{}', 100, 200, 3);
	`);
		if (partiallyInitialized) {
			const fresh = createDb();
			clients.push(fresh.client);
			const { sql } = fresh.client
				.prepare("SELECT sql FROM sqlite_master WHERE name = 'instruments'")
				.get() as { sql: string };
			legacy.exec(sql);
			fresh.client.close();
		}
		legacy.close();

		for (let restart = 0; restart < 2; restart++) {
			const { client } = createDb(path);
			clients.push(client);
			expect(client.prepare('SELECT * FROM candles').all()).toEqual([
				{
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					open_time: 100,
					open: 1,
					high: 3,
					low: 1,
					close: 2,
					volume: 5,
					is_closed: 1
				}
			]);
			expect(client.prepare('SELECT * FROM drawings').all()).toEqual([
				{
					id: 'drawing',
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: '[]',
					style: '{}',
					created_at: 100,
					updated_at: 200
				}
			]);
			expect(client.prepare('SELECT * FROM instruments').all()).toEqual([
				{
					id: 'KRAKEN:BTC/USD',
					provider: 'kraken',
					asset_class: 'crypto',
					exchange: 'KRAKEN',
					symbol: 'BTC/USD',
					display_name: 'BTC/USD',
					base: 'BTC',
					quote: 'USD',
					wire_symbol: 'BTC/USD',
					price_decimals: 1,
					volume_decimals: 8,
					updated_at: 100
				}
			]);
			expect(client.prepare('SELECT name, revision FROM drawing_templates').all()).toEqual([
				{ name: 'Saved', revision: 3 }
			]);
			expect(
				client
					.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_drawings_instrument_created'")
					.get()
			).toBeDefined();
			client.close();
		}
	}
);

it('keeps current multi-provider databases unchanged on repeated startup', () => {
	const directory = mkdtempSync(join(tmpdir(), 'tradingeye-db-'));
	directories.push(directory);
	const path = join(directory, 'current.db');
	const first = createDb(path);
	clients.push(first.client);
	first.client.exec(`
		INSERT INTO candles VALUES ('NASDAQ:AAPL', '1D', 100, 1, 3, 1, 2, 5, 1);
		INSERT INTO drawings VALUES ('drawing', 'NASDAQ:AAPL', 'rectangle', '[]', '{}', 100, 200);
	`);
	first.client.close();
	const second = createDb(path);
	clients.push(second.client);
	expect(second.client.prepare('SELECT instrument FROM candles').all()).toEqual([
		{ instrument: 'NASDAQ:AAPL' }
	]);
	expect(second.client.prepare('SELECT instrument FROM drawings').all()).toEqual([
		{ instrument: 'NASDAQ:AAPL' }
	]);
});

it('rolls back every schema and data change when an upgrade fails', () => {
	const directory = mkdtempSync(join(tmpdir(), 'tradingeye-db-'));
	directories.push(directory);
	const path = join(directory, 'rollback.db');
	const legacy = new Database(path);
	clients.push(legacy);
	legacy.exec(readFileSync(new URL('./fixtures/legacy-schema.sql', import.meta.url), 'utf8'));
	legacy.exec(`
		INSERT INTO candles VALUES ('BTC/USD', '1D', 100, 1, 3, 1, 2, 5, 1);
		INSERT INTO drawings VALUES ('drawing', 'BTC/USD', 'rectangle', '[]', '{}', 100, 200);
		CREATE TRIGGER reject_upgrade BEFORE UPDATE ON drawings
		BEGIN SELECT RAISE(ABORT, 'upgrade blocked'); END;
	`);
	legacy.close();
	expect(() => createDb(path)).toThrow('upgrade blocked');
	const reopened = new Database(path);
	clients.push(reopened);
	expect(reopened.prepare('SELECT pair FROM candles').all()).toEqual([{ pair: 'BTC/USD' }]);
	expect(reopened.prepare('SELECT pair FROM drawings').all()).toEqual([{ pair: 'BTC/USD' }]);
	expect(
		reopened.prepare("SELECT name FROM sqlite_master WHERE name = 'instruments'").get()
	).toBeUndefined();
	expect(
		reopened
			.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_drawings_pair_created'")
			.get()
	).toBeDefined();
	reopened.exec('DROP TRIGGER reject_upgrade');
	reopened.close();
	const retried = createDb(path);
	clients.push(retried.client);
	expect(retried.client.prepare('SELECT instrument FROM drawings').all()).toEqual([
		{ instrument: 'KRAKEN:BTC/USD' }
	]);
});
