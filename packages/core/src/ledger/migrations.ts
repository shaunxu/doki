import type { DatabaseSync } from 'node:sqlite';

/**
 * Ordered, append-only list of migrations. Never edit a shipped entry:
 * add a new one instead. Entry i brings the database to version i + 1.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE suites (
    name        TEXT    NOT NULL,
    version     INTEGER NOT NULL,
    created_at  TEXT    NOT NULL,
    PRIMARY KEY (name, version)
  );
  CREATE TABLE suite_tasks (
    suite_name     TEXT    NOT NULL,
    suite_version  INTEGER NOT NULL,
    position       INTEGER NOT NULL,
    task_id        TEXT    NOT NULL,
    data           TEXT    NOT NULL,
    PRIMARY KEY (suite_name, suite_version, task_id),
    FOREIGN KEY (suite_name, suite_version) REFERENCES suites (name, version)
  );
  CREATE TABLE configs (
    id          TEXT NOT NULL,
    hash        TEXT NOT NULL,
    data        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    saved_at    TEXT NOT NULL,
    PRIMARY KEY (id, hash)
  );
  CREATE TABLE runs (
    id             TEXT    PRIMARY KEY,
    task_id        TEXT    NOT NULL,
    suite_name     TEXT    NOT NULL,
    suite_version  INTEGER NOT NULL,
    config_id      TEXT    NOT NULL,
    config_hash    TEXT    NOT NULL,
    attempt        INTEGER NOT NULL,
    status         TEXT    NOT NULL,
    started_at     TEXT    NOT NULL,
    data           TEXT    NOT NULL,
    FOREIGN KEY (suite_name, suite_version) REFERENCES suites (name, version),
    FOREIGN KEY (config_id, config_hash) REFERENCES configs (id, hash)
  );
  CREATE INDEX runs_by_suite_config ON runs (suite_name, suite_version, config_id);
  CREATE TABLE verdicts (
    run_id  TEXT    PRIMARY KEY REFERENCES runs (id),
    passed  INTEGER NOT NULL,
    data    TEXT    NOT NULL
  );
  `,
];

export const LATEST_VERSION = MIGRATIONS.length;

/** Current version of the database; 0 for a fresh one. */
export function currentVersion(db: DatabaseSync): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  return row?.version ?? 0;
}

/** Applies pending migrations, each in its own transaction. Returns the resulting version. */
export function migrate(db: DatabaseSync, migrations: readonly string[] = MIGRATIONS): number {
  let version = currentVersion(db);
  if (version > migrations.length) {
    throw new Error(`ledger version ${version} is newer than this doki supports (${migrations.length}); upgrade doki`);
  }
  for (; version < migrations.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(migrations[version]!);
      db.exec('DELETE FROM schema_version');
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(version + 1);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return version;
}
