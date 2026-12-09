import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS candles (
	pair TEXT NOT NULL,
	timeframe TEXT NOT NULL,
	open_time INTEGER NOT NULL,
	open REAL NOT NULL,
	high REAL NOT NULL,
	low REAL NOT NULL,
	close REAL NOT NULL,
	volume REAL NOT NULL,
	is_closed INTEGER NOT NULL DEFAULT 1,
	PRIMARY KEY (pair, timeframe, open_time)
);

CREATE TABLE IF NOT EXISTS pairs (
	id TEXT PRIMARY KEY,
	display_name TEXT NOT NULL,
	base TEXT NOT NULL,
	quote TEXT NOT NULL,
	ws_symbol TEXT NOT NULL,
	price_decimals INTEGER NOT NULL,
	volume_decimals INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS drawings (
	id TEXT PRIMARY KEY,
	pair TEXT NOT NULL,
	type TEXT NOT NULL,
	points TEXT NOT NULL,
	style TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drawings_pair_created ON drawings (pair, created_at);
`;

export function createDb(pathOrMemory = ':memory:') {
	const client = new Database(pathOrMemory);
	if (pathOrMemory !== ':memory:') {
		client.pragma('journal_mode = WAL');
		client.pragma('busy_timeout = 5000');
	}
	client.exec(INIT_SQL);
	const db = drizzle(client, { schema });
	return { db, client };
}

export type AppDb = ReturnType<typeof createDb>['db'];
