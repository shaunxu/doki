import { mkdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  validateAgentConfig,
  validateRun,
  validateSuite,
  validateVerdict,
  type AgentConfig,
  type Run,
  type Suite,
  type Task,
  type ValidationResult,
  type Verdict,
} from '@doki/schema';
import { hashConfig } from '../util/hash.ts';
import { migrate } from './migrations.ts';
import { DB_FILE, dokiDir, runDir } from './paths.ts';

export interface RunFilter {
  suite?: { name: string; version?: number };
  configId?: string;
  taskId?: string;
}

export interface StoredConfig {
  config: AgentConfig;
  hash: string;
  createdAt: string;
}

/** The local ledger: SQLite for structured results, `.doki/runs/<id>/` for raw artifacts. */
export interface Ledger {
  readonly repo: string;
  /** Stores a new suite version. Throws if that name and version already exist: versions are immutable. */
  saveSuite(suite: Suite): void;
  /** A specific version, or the latest when `version` is omitted. */
  getSuite(name: string, version?: number): Suite | undefined;
  /** Latest version of every suite, without tasks. */
  listSuites(): { name: string; version: number; createdAt: string; taskCount: number }[];
  /** Stores a config under its content hash and returns the hash. Saving an existing version again marks it as the latest. */
  saveConfig(config: AgentConfig, savedAt?: string): string;
  /** A specific config version, or the most recently saved one for `id`. */
  getConfig(id: string, hash?: string): StoredConfig | undefined;
  saveRun(run: Run): void;
  getRun(id: string): Run | undefined;
  listRuns(filter?: RunFilter): Run[];
  /** Stores or replaces the verdict for a run (re-judging overwrites). */
  saveVerdict(verdict: Verdict): void;
  getVerdict(runId: string): Verdict | undefined;
  /** Absolute path of a run's artifact directory. */
  runDir(runId: string): string;
  /** Creates the artifact directory for a run and returns its path. */
  createRunDir(runId: string): Promise<string>;
  close(): void;
}

function assertValid<T>(kind: string, result: ValidationResult<T>): T {
  if (result.ok) return result.value;
  const detail = result.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
  throw new Error(`invalid ${kind}: ${detail}`);
}

const parse = <T>(row: { data: string }): T => JSON.parse(row.data) as T;

/** Opens (creating if needed) the ledger of `repo` and brings it to the latest schema. */
export function openLedger(repo: string): Ledger {
  mkdirSync(dokiDir(repo), { recursive: true });
  const db = new DatabaseSync(join(dokiDir(repo), DB_FILE));
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  try {
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const transaction = (fn: () => void) => {
    db.exec('BEGIN');
    try {
      fn();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  const tasksOf = (name: string, version: number): Task[] =>
    (
      db
        .prepare('SELECT data FROM suite_tasks WHERE suite_name = ? AND suite_version = ? ORDER BY position')
        .all(name, version) as { data: string }[]
    ).map((row) => parse<Task>(row));

  return {
    repo,

    saveSuite(input) {
      const suite = assertValid('suite', validateSuite(input));
      const exists = db.prepare('SELECT 1 FROM suites WHERE name = ? AND version = ?').get(suite.name, suite.version);
      if (exists) throw new Error(`suite ${suite.name}@v${suite.version} already exists; save a new version instead`);
      transaction(() => {
        db.prepare('INSERT INTO suites (name, version, created_at) VALUES (?, ?, ?)').run(
          suite.name,
          suite.version,
          suite.createdAt,
        );
        const insert = db.prepare(
          'INSERT INTO suite_tasks (suite_name, suite_version, position, task_id, data) VALUES (?, ?, ?, ?, ?)',
        );
        suite.tasks.forEach((task, i) => insert.run(suite.name, suite.version, i, task.id, JSON.stringify(task)));
      });
    },

    getSuite(name, version) {
      const row = (
        version === undefined
          ? db.prepare('SELECT name, version, created_at FROM suites WHERE name = ? ORDER BY version DESC LIMIT 1').get(name)
          : db.prepare('SELECT name, version, created_at FROM suites WHERE name = ? AND version = ?').get(name, version)
      ) as { name: string; version: number; created_at: string } | undefined;
      if (!row) return undefined;
      return { name: row.name, version: row.version, createdAt: row.created_at, tasks: tasksOf(row.name, row.version) };
    },

    listSuites() {
      const rows = db
        .prepare(
          `SELECT s.name, s.version, s.created_at,
                  (SELECT COUNT(*) FROM suite_tasks t WHERE t.suite_name = s.name AND t.suite_version = s.version) AS task_count
             FROM suites s
            WHERE s.version = (SELECT MAX(version) FROM suites WHERE name = s.name)
            ORDER BY s.name`,
        )
        .all() as { name: string; version: number; created_at: string; task_count: number }[];
      return rows.map((r) => ({ name: r.name, version: r.version, createdAt: r.created_at, taskCount: r.task_count }));
    },

    saveConfig(input, savedAt = new Date().toISOString()) {
      const config = assertValid('config', validateAgentConfig(input));
      const hash = hashConfig(config);
      db.prepare(
        `INSERT INTO configs (id, hash, data, created_at, saved_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id, hash) DO UPDATE SET saved_at = excluded.saved_at`,
      ).run(config.id, hash, JSON.stringify(config), savedAt, savedAt);
      return hash;
    },

    getConfig(id, hash) {
      const row = (
        hash === undefined
          ? db.prepare('SELECT hash, data, created_at FROM configs WHERE id = ? ORDER BY saved_at DESC, rowid DESC LIMIT 1').get(id)
          : db.prepare('SELECT hash, data, created_at FROM configs WHERE id = ? AND hash = ?').get(id, hash)
      ) as { hash: string; data: string; created_at: string } | undefined;
      return row ? { config: parse<AgentConfig>(row), hash: row.hash, createdAt: row.created_at } : undefined;
    },

    saveRun(input) {
      const run = assertValid('run', validateRun(input));
      db.prepare(
        `INSERT INTO runs (id, task_id, suite_name, suite_version, config_id, config_hash, attempt, status, started_at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        run.id,
        run.taskId,
        run.suite.name,
        run.suite.version,
        run.configId,
        run.configHash,
        run.attempt,
        run.status,
        run.startedAt,
        JSON.stringify(run),
      );
    },

    getRun(id) {
      const row = db.prepare('SELECT data FROM runs WHERE id = ?').get(id) as { data: string } | undefined;
      return row ? parse<Run>(row) : undefined;
    },

    listRuns(filter = {}) {
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (filter.suite) {
        where.push('suite_name = ?');
        params.push(filter.suite.name);
        if (filter.suite.version !== undefined) {
          where.push('suite_version = ?');
          params.push(filter.suite.version);
        }
      }
      if (filter.configId) {
        where.push('config_id = ?');
        params.push(filter.configId);
      }
      if (filter.taskId) {
        where.push('task_id = ?');
        params.push(filter.taskId);
      }
      const sql = `SELECT data FROM runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at, rowid`;
      return (db.prepare(sql).all(...params) as { data: string }[]).map((row) => parse<Run>(row));
    },

    saveVerdict(input) {
      const verdict = assertValid('verdict', validateVerdict(input));
      db.prepare('INSERT OR REPLACE INTO verdicts (run_id, passed, data) VALUES (?, ?, ?)').run(
        verdict.runId,
        verdict.passed ? 1 : 0,
        JSON.stringify(verdict),
      );
    },

    getVerdict(runId) {
      const row = db.prepare('SELECT data FROM verdicts WHERE run_id = ?').get(runId) as { data: string } | undefined;
      return row ? parse<Verdict>(row) : undefined;
    },

    runDir: (runId) => runDir(repo, runId),

    async createRunDir(runId) {
      const dir = runDir(repo, runId);
      await mkdir(dir, { recursive: true });
      return dir;
    },

    close: () => db.close(),
  };
}
