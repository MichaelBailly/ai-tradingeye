import { DatabaseSync } from 'node:sqlite';
export function transaction<T>(db: DatabaseSync, work: () => T): T {
	db.exec('BEGIN IMMEDIATE');
	try {
		const result = work();
		db.exec('COMMIT');
		return result;
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}
const migrations = [
	`
CREATE TABLE candles (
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

CREATE TABLE instruments (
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

CREATE TABLE drawings (
    id TEXT PRIMARY KEY,
    instrument TEXT NOT NULL,
    type TEXT NOT NULL,
    points TEXT NOT NULL,
    style TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_drawings_instrument_created
    ON drawings (instrument, created_at);

CREATE TABLE drawing_templates (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    style TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX idx_drawing_templates_type_name
    ON drawing_templates (type, normalized_name);

CREATE TABLE provider_settings (
    provider TEXT PRIMARY KEY,
    key_id TEXT,
    secret_key TEXT,
    feed TEXT NOT NULL DEFAULT 'delayed_sip',
    paper INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
);
`,
	"DELETE FROM candles WHERE instrument LIKE 'KRAKEN:%' AND timeframe = '1W';",
	'CREATE TABLE archive_state (key TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, value TEXT NOT NULL); CREATE TABLE archive_coverage (instrument TEXT NOT NULL, source TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, PRIMARY KEY(instrument,source));',
	'ALTER TABLE drawings ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;',
	'ALTER TABLE instruments ADD COLUMN tick_size TEXT;',
	`CREATE TABLE okx_history (
		region TEXT NOT NULL, instrument TEXT NOT NULL, timeframe TEXT NOT NULL,
		oldest INTEGER NOT NULL, exhausted INTEGER NOT NULL,
		PRIMARY KEY(region,instrument,timeframe)
	);`,
	`
ALTER TABLE candles RENAME TO previous_candles;
ALTER TABLE instruments RENAME TO previous_instruments;
CREATE TABLE candles (
    instrument TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    open_time INTEGER NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL NOT NULL,
    is_closed INTEGER NOT NULL DEFAULT 1,
    region TEXT NOT NULL DEFAULT 'global',
    PRIMARY KEY (instrument, timeframe, region, open_time)
);

CREATE TABLE instruments (
    id TEXT NOT NULL,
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
    updated_at INTEGER NOT NULL,
    tick_size TEXT,
    region TEXT NOT NULL DEFAULT 'global',
    PRIMARY KEY (id, region)
);

INSERT INTO candles SELECT instrument,timeframe,open_time,open,high,low,close,volume,is_closed,'global' FROM previous_candles;
INSERT INTO instruments SELECT id,provider,asset_class,exchange,symbol,display_name,base,quote,wire_symbol,price_decimals,volume_decimals,updated_at,tick_size,'global' FROM previous_instruments;
DROP TABLE previous_candles;
DROP TABLE previous_instruments;
CREATE TABLE IF NOT EXISTS okx_settings (id INTEGER PRIMARY KEY CHECK(id=1), region TEXT NOT NULL);
`,
	`CREATE TABLE IF NOT EXISTS okx_latest (
		region TEXT NOT NULL, instrument TEXT NOT NULL, timeframe TEXT NOT NULL,
		snapshot TEXT NOT NULL, PRIMARY KEY(region,instrument,timeframe)
	);`,
	'ALTER TABLE instruments ADD COLUMN active INTEGER NOT NULL DEFAULT 1;'
];
export function openDatabase(file: string) {
	const db = new DatabaseSync(file);
	try {
		db.exec('PRAGMA busy_timeout=5000');
		transaction(db, () => {
			const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
			if (version > migrations.length) throw new Error('Unsupported newer database version');
			for (const sql of migrations.slice(version)) db.exec(sql);
			db.exec('PRAGMA user_version=' + migrations.length);
		});
		db.exec('PRAGMA journal_mode=WAL');
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
