import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS candles (
	instrument TEXT NOT NULL,
	timeframe TEXT NOT NULL,
	open_time INTEGER NOT NULL,
	open REAL NOT NULL,
	high REAL NOT NULL,
	low REAL NOT NULL,
	close REAL NOT NULL,
	volume REAL NOT NULL,
	is_closed INTEGER NOT NULL DEFAULT 1,
	PRIMARY KEY (instrument, timeframe, open_time)
);

CREATE TABLE IF NOT EXISTS instruments (
	id TEXT PRIMARY KEY,
	provider TEXT NOT NULL,
	asset_class TEXT NOT NULL,
	exchange TEXT NOT NULL,
	symbol TEXT NOT NULL,
	display_name TEXT NOT NULL,
	base TEXT,
	quote TEXT,
	wire_symbol TEXT NOT NULL,
	price_decimals INTEGER NOT NULL,
	volume_decimals INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS drawings (
	id TEXT PRIMARY KEY,
	instrument TEXT NOT NULL,
	type TEXT NOT NULL,
	points TEXT NOT NULL,
	style TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drawings_instrument_created ON drawings (instrument, created_at);

CREATE TABLE IF NOT EXISTS drawing_templates (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL,
	name TEXT NOT NULL,
	normalized_name TEXT NOT NULL,
	style TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	revision INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_templates_type_name
	ON drawing_templates (type, normalized_name);
`;

export function createDb(pathOrMemory = ':memory:') {
	const client = new Database(pathOrMemory);
	try {
		if (pathOrMemory !== ':memory:') {
			client.pragma('busy_timeout = 5000');
			client.pragma('journal_mode = WAL');
		}
		client
			.transaction(() => {
				// CREATE TABLE IF NOT EXISTS leaves pre-Instrument tables unchanged.
				// Upgrade their keys before INIT_SQL creates the Instrument index.
				for (const table of ['candles', 'drawings']) {
					const columns = client.pragma(`table_info(${table})`) as { name: string }[];
					if (columns.some((column) => column.name === 'pair')) {
						client.exec(`
						ALTER TABLE ${table} RENAME COLUMN pair TO instrument;
						UPDATE ${table} SET instrument = 'KRAKEN:' || instrument;
					`);
					}
				}
				client.exec('DROP INDEX IF EXISTS idx_drawings_pair_created');
				client.exec(INIT_SQL);
				if (
					client
						.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pairs'")
						.get()
				) {
					client.exec(`
					INSERT INTO instruments (
						id, provider, asset_class, exchange, symbol, display_name, base, quote,
						wire_symbol, price_decimals, volume_decimals, updated_at
					)
					SELECT 'KRAKEN:' || id, 'kraken', 'crypto', 'KRAKEN', id, display_name,
						base, quote, ws_symbol, price_decimals, volume_decimals, updated_at
					FROM pairs WHERE true
					ON CONFLICT(id) DO NOTHING;
					DROP TABLE pairs;
				`);
				}
			})
			.immediate();
		const db = drizzle(client, { schema });
		return { db, client };
	} catch (error) {
		client.close();
		throw error;
	}
}

export type AppDb = ReturnType<typeof createDb>['db'];
