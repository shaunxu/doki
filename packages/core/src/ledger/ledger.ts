import { readdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  validateAgentConfig,
  validateBaseline,
  validateRun,
  validateSuite,
  validateVerdict,
  type AgentConfig,
  type Baseline,
  type Run,
  type Suite,
  type ValidationIssue,
  type ValidationResult,
  type Verdict,
} from '@doki/schema';
import { hashConfig } from '../util/hash.ts';
import { LedgerFileError, createRecord, describeIssues, isMissing, readRecord, writeRecord } from './files.ts';
import { BASELINES_DIR, CONFIGS_DIR, RUN_FILE, RUNS_DIR, SUITES_DIR, VERDICT_FILE, dokiDir, runDir } from './paths.ts';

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

/**
 * The local ledger: plain JSON files under `.doki/`, readable and diffable without any tool.
 *
 * - `suites/<name>/v<N>.json`: immutable suite versions
 * - `configs/<id>.json`: the current version of a config; `configs/<id>/<hash>.json`: every version
 * - `runs/<run-id>/run.json` and `verdict.json`, next to the run's raw artifacts
 * - `baselines/<suite>.json`: the runs a suite is compared against
 */
export interface Ledger {
  readonly repo: string;
  /** Stores a new suite version. Throws if that name and version already exist: versions are immutable. */
  saveSuite(suite: Suite): void;
  /** A specific version, or the latest when `version` is omitted. */
  getSuite(name: string, version?: number): Suite | undefined;
  /** Latest version of every suite, without tasks. */
  listSuites(): { name: string; version: number; createdAt: string; taskCount: number }[];
  /** Stores a config under its content hash and returns the hash. Saving an existing version again makes it current. */
  saveConfig(config: AgentConfig, savedAt?: string): string;
  /** A specific config version, or the current one for `id`. */
  getConfig(id: string, hash?: string): StoredConfig | undefined;
  /** Stores a run record. Throws if the id exists or the suite version or config version it uses is unknown. */
  saveRun(run: Run): void;
  getRun(id: string): Run | undefined;
  /** Runs matching `filter`, ordered by start time. */
  listRuns(filter?: RunFilter): Run[];
  /** Stores or replaces the verdict for a run (re-judging overwrites). */
  saveVerdict(verdict: Verdict): void;
  getVerdict(runId: string): Verdict | undefined;
  /** Sets (or replaces) the baseline of a suite. Its runs must exist. */
  saveBaseline(baseline: Baseline): void;
  getBaseline(suiteName: string): Baseline | undefined;
  /** Absolute path of a run's artifact directory. */
  runDir(runId: string): string;
  /** Creates the artifact directory for a run and returns its path. */
  createRunDir(runId: string): Promise<string>;
  /** Releases the ledger. Files need no cleanup; kept so callers do not depend on the storage. */
  close(): void;
}

function assertValid<T>(kind: string, result: ValidationResult<T>): T {
  if (result.ok) return result.value;
  throw new Error(`invalid ${kind}: ${describeIssues(result)}`);
}

interface ConfigRecord {
  hash: string;
  createdAt: string;
  savedAt: string;
  config: AgentConfig;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T/;

function validateConfigRecord(value: unknown): ValidationResult<ConfigRecord> {
  const v = value as Record<string, unknown>;
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(v)) {
    if (!['hash', 'createdAt', 'savedAt', 'config'].includes(key)) issues.push({ path: key, message: 'unknown field' });
  }
  if (typeof v.hash !== 'string' || !SHA256_PATTERN.test(v.hash)) {
    issues.push({ path: 'hash', message: 'expected a lowercase hex SHA-256 digest' });
  }
  for (const key of ['createdAt', 'savedAt'] as const) {
    if (typeof v[key] !== 'string' || !ISO_DATE.test(v[key])) issues.push({ path: key, message: 'expected an ISO 8601 date' });
  }
  const config = validateAgentConfig(v.config);
  if (!config.ok) issues.push(...config.issues.map((i) => ({ ...i, path: i.path ? `config.${i.path}` : 'config' })));
  if (issues.length) return { ok: false, issues };
  return { ok: true, value: value as ConfigRecord };
}

const readDir = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
};

const VERSION_FILE = /^v([1-9][0-9]*)\.json$/;

/** Opens the ledger of `repo`. Directories are created on first write. */
export function openLedger(repo: string): Ledger {
  const root = dokiDir(repo);
  const suitesDir = join(root, SUITES_DIR);
  const configsDir = join(root, CONFIGS_DIR);
  const runsDir = join(root, RUNS_DIR);

  const suiteFile = (name: string, version: number) => join(suitesDir, name, `v${version}.json`);
  const versionsOf = (name: string): number[] =>
    readDir(join(suitesDir, name))
      .map((f) => VERSION_FILE.exec(f)?.[1])
      .filter((v): v is string => v !== undefined)
      .map(Number)
      .sort((a, b) => a - b);

  const readSuite = (name: string, version: number): Suite | undefined => {
    const suite = readRecord(suiteFile(name, version), validateSuite, repo);
    if (suite && (suite.name !== name || suite.version !== version)) {
      throw new Error(`${suiteFile(name, version)}: holds ${suite.name}@v${suite.version}, not ${name}@v${version}`);
    }
    return suite;
  };

  const configVersionFile = (id: string, hash: string) => join(configsDir, id, `${hash}.json`);
  const currentConfigFile = (id: string) => join(configsDir, `${id}.json`);
  const toStored = (r: ConfigRecord): StoredConfig => ({ config: r.config, hash: r.hash, createdAt: r.createdAt });
  const readConfig = (path: string, id: string): ConfigRecord | undefined => {
    const record = readRecord(path, validateConfigRecord, repo);
    if (!record) return undefined;
    const shown = relative(repo, path);
    if (record.config.id !== id) throw new LedgerFileError(shown, `holds config "${record.config.id}", not "${id}"`);
    // Runs record the hash, so a config edited by hand must not keep claiming its old hash.
    if (hashConfig(record.config) !== record.hash) {
      throw new LedgerFileError(
        shown,
        'config was edited by hand and no longer matches its hash; define it again (doki run --config <id> --adapter ...)',
      );
    }
    return record;
  };

  const readRun = (dir: string) => readRecord(join(dir, RUN_FILE), validateRun, repo);
  const runDirOf = (id: string): string | undefined => {
    try {
      return runDir(repo, id);
    } catch {
      return undefined;
    }
  };

  // Names come from validated data (suite names, config ids) but may arrive from callers unvalidated on reads.
  const safeName = (name: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..');

  return {
    repo,

    saveSuite(input) {
      const suite = assertValid('suite', validateSuite(input));
      if (!createRecord(suiteFile(suite.name, suite.version), suite)) {
        throw new Error(`suite ${suite.name}@v${suite.version} already exists; save a new version instead`);
      }
    },

    getSuite(name, version) {
      if (!safeName(name)) return undefined;
      const target = version ?? versionsOf(name).at(-1);
      return target === undefined ? undefined : readSuite(name, target);
    },

    listSuites() {
      return readDir(suitesDir).flatMap((name) => {
        const latest = versionsOf(name).at(-1);
        const suite = latest === undefined ? undefined : readSuite(name, latest);
        return suite ? [{ name, version: suite.version, createdAt: suite.createdAt, taskCount: suite.tasks.length }] : [];
      });
    },

    saveConfig(input, savedAt = new Date().toISOString()) {
      const config = assertValid('config', validateAgentConfig(input));
      const hash = hashConfig(config);
      const existing = readConfig(configVersionFile(config.id, hash), config.id);
      const record: ConfigRecord = { hash, createdAt: existing?.createdAt ?? savedAt, savedAt, config };
      writeRecord(configVersionFile(config.id, hash), record);
      writeRecord(currentConfigFile(config.id), record);
      return hash;
    },

    getConfig(id, hash) {
      if (!safeName(id) || (hash !== undefined && !SHA256_PATTERN.test(hash))) return undefined;
      const record = readConfig(hash === undefined ? currentConfigFile(id) : configVersionFile(id, hash), id);
      return record ? toStored(record) : undefined;
    },

    saveRun(input) {
      const run = assertValid('run', validateRun(input));
      if (!readSuite(run.suite.name, run.suite.version)) {
        throw new Error(`run ${run.id} uses unknown suite ${run.suite.name}@v${run.suite.version}`);
      }
      if (!safeName(run.configId) || !readConfig(configVersionFile(run.configId, run.configHash), run.configId)) {
        throw new Error(`run ${run.id} uses unknown config ${run.configId} (${run.configHash.slice(0, 12)})`);
      }
      if (!createRecord(join(runDir(repo, run.id), RUN_FILE), run)) throw new Error(`run ${run.id} already exists`);
    },

    getRun(id) {
      const dir = runDirOf(id);
      return dir === undefined ? undefined : readRun(dir);
    },

    listRuns(filter = {}) {
      const runs: Run[] = [];
      for (const id of readDir(runsDir)) {
        // Directories without run.json belong to runs still in progress.
        const run = readRun(join(runsDir, id));
        if (!run) continue;
        if (filter.suite && run.suite.name !== filter.suite.name) continue;
        if (filter.suite?.version !== undefined && run.suite.version !== filter.suite.version) continue;
        if (filter.configId && run.configId !== filter.configId) continue;
        if (filter.taskId && run.taskId !== filter.taskId) continue;
        runs.push(run);
      }
      return runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
    },

    saveVerdict(input) {
      const verdict = assertValid('verdict', validateVerdict(input));
      const dir = runDir(repo, verdict.runId);
      if (!readRun(dir)) throw new Error(`verdict refers to unknown run ${verdict.runId}`);
      writeRecord(join(dir, VERDICT_FILE), verdict);
    },

    getVerdict(runId) {
      const dir = runDirOf(runId);
      return dir === undefined ? undefined : readRecord(join(dir, VERDICT_FILE), validateVerdict, repo);
    },

    saveBaseline(input) {
      const baseline = assertValid('baseline', validateBaseline(input));
      const missing = baseline.runIds.filter((id) => !readRun(runDir(repo, id)));
      if (missing.length > 0) throw new Error(`baseline refers to unknown run(s): ${missing.join(', ')}`);
      writeRecord(join(root, BASELINES_DIR, `${baseline.suite.name}.json`), baseline);
    },

    getBaseline(suiteName) {
      if (!safeName(suiteName)) return undefined;
      return readRecord(join(root, BASELINES_DIR, `${suiteName}.json`), validateBaseline, repo);
    },

    runDir: (runId) => runDir(repo, runId),

    async createRunDir(runId) {
      const dir = runDir(repo, runId);
      await mkdir(dir, { recursive: true });
      return dir;
    },

    close() {},
  };
}
