use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, Transaction};
use rusqlite_migration::Migrations;
use tokio::sync::oneshot;

use crate::ipc::IpcError;
use crate::persistence::migrations::{SUPPORTED_SCHEMA_VERSION, desktop_migrations};

pub const DB_FILENAME: &str = "tradingeye.db";
pub const BUSY_TIMEOUT_MS: u64 = 5_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PersistenceError {
    DirectoryUnavailable,
    CorruptOrUnreadable,
    UnsupportedNewerSchema { found: usize, supported: usize },
    MigrationFailed,
    QueryFailed,
    WorkerClosed,
}

impl PersistenceError {
    pub fn sanitized_message(&self) -> String {
        match self {
            Self::DirectoryUnavailable => {
                "Local data directory could not be created or accessed.".to_string()
            }
            Self::CorruptOrUnreadable => {
                "Local database could not be opened or is corrupted. Existing files have been preserved."
                    .to_string()
            }
            Self::UnsupportedNewerSchema { found, supported } => format!(
                "Local database schema version {found} is newer than this version of ai-tradingeye supports (version {supported}). Existing files have been preserved."
            ),
            Self::MigrationFailed => {
                "Local database migration failed. Existing files have been preserved.".to_string()
            }
            Self::QueryFailed => "Local storage operation failed.".to_string(),
            Self::WorkerClosed => "Local storage worker is not available.".to_string(),
        }
    }
}

impl fmt::Display for PersistenceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.sanitized_message())
    }
}

impl std::error::Error for PersistenceError {}

impl From<PersistenceError> for IpcError {
    fn from(value: PersistenceError) -> Self {
        IpcError::storage_failure(value.sanitized_message())
    }
}

type DbJob = Box<dyn FnOnce(&mut Connection) + Send + 'static>;

#[derive(Clone, Debug)]
pub struct DatabaseWorker {
    sender: mpsc::Sender<DbJob>,
    db_path: PathBuf,
}

impl DatabaseWorker {
    /// Opens (or creates on first installation) the desktop SQLite database inside `data_dir`,
    /// verifies schema compatibility, enables WAL and a 5-second busy timeout, runs ordered
    /// migrations, and hands exclusive connection ownership to one dedicated blocking worker thread.
    pub fn open(data_dir: impl Into<PathBuf>) -> Result<Self, PersistenceError> {
        Self::open_with_migrations(
            data_dir.into(),
            desktop_migrations(),
            SUPPORTED_SCHEMA_VERSION,
        )
    }

    pub fn open_with_migrations(
        data_dir: PathBuf,
        migrations: Migrations<'static>,
        supported_version: usize,
    ) -> Result<Self, PersistenceError> {
        let db_path = data_dir.join(DB_FILENAME);
        let (tx, rx) = mpsc::channel::<DbJob>();
        let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), PersistenceError>>(1);
        let worker_data_dir = data_dir;
        let worker_db_path = db_path.clone();

        thread::Builder::new()
            .name("tradingeye-db".to_string())
            .spawn(move || {
                let mut conn = match initialize_connection(
                    &worker_data_dir,
                    &worker_db_path,
                    &migrations,
                    supported_version,
                ) {
                    Ok(conn) => {
                        let _ = init_tx.send(Ok(()));
                        conn
                    }
                    Err(err) => {
                        let _ = init_tx.send(Err(err));
                        return;
                    }
                };

                while let Ok(job) = rx.recv() {
                    job(&mut conn);
                }
            })
            .map_err(|_| PersistenceError::WorkerClosed)?;

        match init_rx.recv() {
            Ok(Ok(())) => Ok(Self {
                sender: tx,
                db_path,
            }),
            Ok(Err(err)) => Err(err),
            Err(_) => Err(PersistenceError::WorkerClosed),
        }
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Runs a single closure on the dedicated database worker thread without blocking async tasks.
    pub async fn execute<T, F>(&self, op: F) -> Result<T, PersistenceError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, PersistenceError> + Send + 'static,
    {
        let (reply_tx, reply_rx) = oneshot::channel();
        let job: DbJob = Box::new(move |conn| {
            let _ = reply_tx.send(op(conn));
        });
        self.sender
            .send(job)
            .map_err(|_| PersistenceError::WorkerClosed)?;
        reply_rx.await.map_err(|_| PersistenceError::WorkerClosed)?
    }

    /// Runs a single SQLite transaction as one atomic worker operation (no network I/O inside).
    pub async fn transaction<T, F>(&self, op: F) -> Result<T, PersistenceError>
    where
        T: Send + 'static,
        F: FnOnce(&Transaction<'_>) -> Result<T, PersistenceError> + Send + 'static,
    {
        self.execute(move |conn| {
            let tx = conn
                .transaction()
                .map_err(|_| PersistenceError::QueryFailed)?;
            let output = op(&tx)?;
            tx.commit().map_err(|_| PersistenceError::QueryFailed)?;
            Ok(output)
        })
        .await
    }
}

fn initialize_connection(
    data_dir: &Path,
    db_path: &Path,
    migrations: &Migrations<'static>,
    supported_version: usize,
) -> Result<Connection, PersistenceError> {
    if data_dir.exists() && !data_dir.is_dir() {
        return Err(PersistenceError::DirectoryUnavailable);
    }
    fs::create_dir_all(data_dir).map_err(|_| PersistenceError::DirectoryUnavailable)?;

    // Inspect any pre-existing database file strictly read-only first so corrupt files or
    // databases created by a newer app version are rejected without touching a single byte.
    if db_path.exists() {
        if !db_path.is_file() {
            return Err(PersistenceError::CorruptOrUnreadable);
        }
        preflight_existing_database(db_path, supported_version)?;
    }

    let mut conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| PersistenceError::CorruptOrUnreadable)?;

    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))
        .map_err(|_| PersistenceError::CorruptOrUnreadable)?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|_| PersistenceError::CorruptOrUnreadable)?;

    let journal_mode: String = conn
        .pragma_query_value(None, "journal_mode", |row| row.get(0))
        .map_err(|_| PersistenceError::CorruptOrUnreadable)?;
    if !journal_mode.eq_ignore_ascii_case("wal") {
        return Err(PersistenceError::CorruptOrUnreadable);
    }

    migrations
        .to_latest(&mut conn)
        .map_err(|_| PersistenceError::MigrationFailed)?;

    Ok(conn)
}

fn preflight_existing_database(
    db_path: &Path,
    supported_version: usize,
) -> Result<(), PersistenceError> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| PersistenceError::CorruptOrUnreadable)?;

    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))
        .map_err(|_| PersistenceError::CorruptOrUnreadable)?;

    // Reading sqlite_master forces SQLite to parse the database header and schema b-tree,
    // surfacing corrupt or non-SQLite files immediately while strictly read-only.
    let _table_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM sqlite_master", [], |row| row.get(0))
        .map_err(|_| PersistenceError::CorruptOrUnreadable)?;

    let user_version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|_| PersistenceError::CorruptOrUnreadable)?;

    if user_version < 0 {
        return Err(PersistenceError::CorruptOrUnreadable);
    }

    let found = user_version as usize;
    if found > supported_version {
        return Err(PersistenceError::UnsupportedNewerSchema {
            found,
            supported: supported_version,
        });
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite_migration::M;
    use tempfile::tempdir;

    #[tokio::test]
    async fn fresh_startup_creates_wal_database_with_busy_timeout_on_dedicated_worker() {
        let dir = tempdir().unwrap();
        let worker = DatabaseWorker::open(dir.path()).unwrap();

        assert_eq!(worker.db_path(), dir.path().join(DB_FILENAME));
        assert!(worker.db_path().is_file());

        let (thread_name, journal_mode, busy_timeout, schema_version) = worker
            .execute(|conn| {
                let thread_name = thread::current().name().unwrap_or_default().to_string();
                let journal_mode: String = conn
                    .pragma_query_value(None, "journal_mode", |row| row.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let busy_timeout: i64 = conn
                    .pragma_query_value(None, "busy_timeout", |row| row.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let schema_version: usize = conn
                    .pragma_query_value(None, "user_version", |row| row.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                Ok((thread_name, journal_mode, busy_timeout, schema_version))
            })
            .await
            .unwrap();

        assert_eq!(thread_name, "tradingeye-db");
        assert_eq!(journal_mode.to_lowercase(), "wal");
        assert_eq!(busy_timeout, BUSY_TIMEOUT_MS as i64);
        assert_eq!(schema_version, SUPPORTED_SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn transaction_rolls_back_atomically_on_error() {
        let dir = tempdir().unwrap();
        let worker = DatabaseWorker::open(dir.path()).unwrap();

        let result: Result<(), PersistenceError> = worker
            .transaction(|tx| {
                tx.execute(
                    "INSERT INTO drawings (id, instrument, type, points, style, created_at, updated_at)
                     VALUES ('d1', 'KRAKEN:BTC/USD', 'ray', '[]', '{}', 1000, 1000)",
                    [],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;
                Err(PersistenceError::QueryFailed)
            })
            .await;

        assert_eq!(result, Err(PersistenceError::QueryFailed));

        let count: i64 = worker
            .execute(|conn| {
                conn.query_row("SELECT COUNT(*) FROM drawings", [], |row| row.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)
            })
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    // These synthetic v1/v2 fixtures exercise worker migration behavior independently
    // of the application's current schema version.
    const TEST_DRAWINGS_SCHEMA: &str = "CREATE TABLE drawings (
        id TEXT PRIMARY KEY,
        instrument TEXT NOT NULL,
        type TEXT NOT NULL,
        points TEXT NOT NULL,
        style TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );";

    #[tokio::test]
    async fn subsequent_startup_migrates_existing_database_transactionally_without_data_loss() {
        let dir = tempdir().unwrap();
        let worker_v1 = DatabaseWorker::open_with_migrations(
            dir.path().to_path_buf(),
            Migrations::new(vec![M::up(TEST_DRAWINGS_SCHEMA)]),
            1,
        )
        .unwrap();
        worker_v1
            .transaction(|tx| {
                tx.execute(
                    "INSERT INTO drawings (id, instrument, type, points, style, created_at, updated_at)
                     VALUES ('d-keep', 'KRAKEN:BTC/USD', 'rectangle', '[]', '{}', 1000, 1000)",
                    [],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;
                Ok(())
            })
            .await
            .unwrap();
        drop(worker_v1);

        let v2_migrations = Migrations::new(vec![
            M::up(TEST_DRAWINGS_SCHEMA),
            M::up("ALTER TABLE drawings ADD COLUMN label TEXT NOT NULL DEFAULT '';"),
        ]);

        let worker_v2 =
            DatabaseWorker::open_with_migrations(dir.path().to_path_buf(), v2_migrations, 2)
                .unwrap();

        let (version, preserved_id, default_label): (usize, String, String) = worker_v2
            .execute(|conn| {
                let version: usize = conn
                    .pragma_query_value(None, "user_version", |row| row.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let (id, label): (String, String) = conn
                    .query_row(
                        "SELECT id, label FROM drawings WHERE id = 'd-keep'",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                Ok((version, id, label))
            })
            .await
            .unwrap();

        assert_eq!(version, 2);
        assert_eq!(preserved_id, "d-keep");
        assert_eq!(default_label, "");
    }

    #[tokio::test]
    async fn failing_migration_rolls_back_and_preserves_existing_schema_and_rows() {
        let dir = tempdir().unwrap();
        let worker_v1 = DatabaseWorker::open_with_migrations(
            dir.path().to_path_buf(),
            Migrations::new(vec![M::up(TEST_DRAWINGS_SCHEMA)]),
            1,
        )
        .unwrap();
        worker_v1
            .transaction(|tx| {
                tx.execute(
                    "INSERT INTO drawings (id, instrument, type, points, style, created_at, updated_at)
                     VALUES ('d-safe', 'KRAKEN:BTC/USD', 'ray', '[]', '{}', 2000, 2000)",
                    [],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;
                Ok(())
            })
            .await
            .unwrap();
        drop(worker_v1);

        let broken_v2 = Migrations::new(vec![
            M::up(TEST_DRAWINGS_SCHEMA),
            M::up("CREATE TABLE partial_upgrade (id TEXT); THIS IS INVALID SQL;"),
        ]);

        let err = DatabaseWorker::open_with_migrations(dir.path().to_path_buf(), broken_v2, 2)
            .unwrap_err();
        assert_eq!(err, PersistenceError::MigrationFailed);

        // Reopen with v1 and confirm original data & schema version remain intact
        let reopened = DatabaseWorker::open_with_migrations(
            dir.path().to_path_buf(),
            Migrations::new(vec![M::up(TEST_DRAWINGS_SCHEMA)]),
            1,
        )
        .unwrap();
        let (version, row_count, partial_exists): (usize, i64, i64) = reopened
            .execute(|conn| {
                let version: usize = conn
                    .pragma_query_value(None, "user_version", |row| row.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let row_count: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM drawings WHERE id = 'd-safe'",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let partial_exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sqlite_master WHERE name = 'partial_upgrade'",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                Ok((version, row_count, partial_exists))
            })
            .await
            .unwrap();

        assert_eq!(version, 1);
        assert_eq!(row_count, 1);
        assert_eq!(partial_exists, 0);
    }

    #[test]
    fn unsupported_newer_schema_is_rejected_without_modifying_database_file() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join(DB_FILENAME);

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.pragma_update(None, "user_version", 99_i64).unwrap();
            conn.execute("CREATE TABLE future_table (id TEXT PRIMARY KEY)", [])
                .unwrap();
        }

        let before_bytes = fs::read(&db_path).unwrap();
        let err = DatabaseWorker::open(dir.path()).unwrap_err();
        let after_bytes = fs::read(&db_path).unwrap();

        assert_eq!(
            err,
            PersistenceError::UnsupportedNewerSchema {
                found: 99,
                supported: SUPPORTED_SCHEMA_VERSION,
            }
        );
        assert_eq!(before_bytes, after_bytes);
        assert!(
            !dir.path().join(format!("{DB_FILENAME}-wal")).exists(),
            "read-only preflight must not create WAL sidecar for newer schema"
        );
    }

    #[test]
    fn corrupt_database_file_is_rejected_and_preserved_unmodified() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join(DB_FILENAME);
        let original = b"not a valid sqlite database payload -- keep untouched!".to_vec();
        fs::write(&db_path, &original).unwrap();

        let err = DatabaseWorker::open(dir.path()).unwrap_err();
        assert_eq!(err, PersistenceError::CorruptOrUnreadable);
        assert_eq!(fs::read(&db_path).unwrap(), original);
    }

    #[test]
    fn unwritable_or_file_blocking_data_dir_reports_directory_unavailable_and_preserves_file() {
        let dir = tempdir().unwrap();
        let blocking_file = dir.path().join("blocked-data-dir");
        fs::write(&blocking_file, b"sentinel").unwrap();

        let err = DatabaseWorker::open(&blocking_file).unwrap_err();
        assert_eq!(err, PersistenceError::DirectoryUnavailable);
        assert_eq!(fs::read(&blocking_file).unwrap(), b"sentinel");
    }
}
