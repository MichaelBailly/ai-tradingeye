use rusqlite_migration::{M, Migrations};

/// Current supported SQLite schema version (`PRAGMA user_version`).
/// Must always equal the number of migrations in `desktop_migrations()`.
pub const SUPPORTED_SCHEMA_VERSION: usize = 3;

const INITIAL_SCHEMA_SQL: &str = r#"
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
"#;

/// Ordered desktop SQLite migrations — sole schema authority for the desktop app.
pub fn desktop_migrations() -> Migrations<'static> {
    Migrations::new(vec![
        M::up(INITIAL_SCHEMA_SQL),
        // Native Kraken weeks start Thursday. Monday weeks must be rebuilt from daily data.
        M::up("DELETE FROM candles WHERE instrument LIKE 'KRAKEN:%' AND timeframe = '1W';"),
        M::up(
            "CREATE TABLE archive_state (key TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, value TEXT NOT NULL); CREATE TABLE archive_coverage (instrument TEXT NOT NULL, source TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, PRIMARY KEY(instrument,source));",
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{Connection, params};

    #[test]
    fn migrations_pass_rusqlite_migration_validation() {
        desktop_migrations()
            .validate()
            .expect("desktop migrations should validate cleanly");
    }

    #[test]
    fn upgrading_discards_only_legacy_kraken_weekly_candles() {
        let mut conn = Connection::open_in_memory().unwrap();
        desktop_migrations().to_version(&mut conn, 1).unwrap();
        for (instrument, timeframe) in [
            ("KRAKEN:BTC/USD", "1W"),
            ("KRAKEN:ETH/USD", "1W"),
            ("KRAKEN:BTC/USD", "1D"),
            ("NASDAQ:AAPL", "1W"),
        ] {
            conn.execute("INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume) VALUES (?1, ?2, 0, 1, 2, 1, 2, 10)", params![instrument, timeframe]).unwrap();
        }
        desktop_migrations().to_latest(&mut conn).unwrap();
        let rows: Vec<(String, String)> = conn
            .prepare("SELECT instrument, timeframe FROM candles ORDER BY instrument")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(
            rows,
            vec![
                ("KRAKEN:BTC/USD".into(), "1D".into()),
                ("NASDAQ:AAPL".into(), "1W".into())
            ]
        );
    }

    #[test]
    fn initial_migration_creates_authoritative_schema_and_constraints() {
        let mut conn = Connection::open_in_memory().unwrap();
        desktop_migrations().to_latest(&mut conn).unwrap();

        let version: usize = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, SUPPORTED_SCHEMA_VERSION);

        // Verify candles composite primary key and default is_closed = 1
        conn.execute(
            "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                "KRAKEN:BTC/USD",
                "1D",
                1_700_000_000_i64,
                35_000.0,
                36_000.0,
                34_500.0,
                35_500.0,
                123.4
            ],
        )
        .unwrap();
        let is_closed: i64 = conn
            .query_row(
                "SELECT is_closed FROM candles WHERE instrument = 'KRAKEN:BTC/USD'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(is_closed, 1);

        let dup_candle = conn.execute(
            "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume)
             VALUES ('KRAKEN:BTC/USD', '1D', 1700000000, 1, 2, 1, 2, 1)",
            [],
        );
        assert!(
            dup_candle.is_err(),
            "candles primary key should reject duplicates"
        );

        // Verify instruments table accepts crypto (base/quote) and equity (null base/quote)
        conn.execute(
            "INSERT INTO instruments (id, provider, asset_class, exchange, symbol, display_name, base, quote, wire_symbol, price_decimals, volume_decimals, updated_at)
             VALUES ('NASDAQ:AAPL', 'alpaca', 'us_equity', 'NASDAQ', 'AAPL', 'Apple Inc.', NULL, NULL, 'AAPL', 2, 0, 1700000000000)",
            [],
        )
        .unwrap();

        // Verify drawings table and idx_drawings_instrument_created index
        let drawings_idx: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_drawings_instrument_created'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(drawings_idx, 1);

        // Verify drawing_templates normalized-name uniqueness per type and default revision = 1
        conn.execute(
            "INSERT INTO drawing_templates (id, type, name, normalized_name, style, created_at, updated_at)
             VALUES ('tpl-1', 'rectangle', 'Default Box', 'default box', '{}', 1000, 1000)",
            [],
        )
        .unwrap();
        let rev: i64 = conn
            .query_row(
                "SELECT revision FROM drawing_templates WHERE id = 'tpl-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rev, 1);

        let dup_template = conn.execute(
            "INSERT INTO drawing_templates (id, type, name, normalized_name, style, created_at, updated_at)
             VALUES ('tpl-2', 'rectangle', 'DEFAULT BOX', 'default box', '{}', 1001, 1001)",
            [],
        );
        assert!(
            dup_template.is_err(),
            "drawing_templates must enforce unique (type, normalized_name)"
        );

        // Different type with same normalized_name is allowed
        conn.execute(
            "INSERT INTO drawing_templates (id, type, name, normalized_name, style, created_at, updated_at)
             VALUES ('tpl-3', 'ray', 'Default Box', 'default box', '{}', 1002, 1002)",
            [],
        )
        .unwrap();

        // Verify provider_settings defaults (delayed_sip, paper = 1)
        conn.execute(
            "INSERT INTO provider_settings (provider, updated_at) VALUES ('alpaca', 1700000000000)",
            [],
        )
        .unwrap();
        let (feed, paper): (String, i64) = conn
            .query_row(
                "SELECT feed, paper FROM provider_settings WHERE provider = 'alpaca'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(feed, "delayed_sip");
        assert_eq!(paper, 1);
    }
}
