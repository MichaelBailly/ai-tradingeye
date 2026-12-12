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
