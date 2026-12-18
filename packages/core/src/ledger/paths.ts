import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

/** Everything doki keeps lives here, inside the repository under evaluation. */
export const DOKI_DIR = '.doki';
/** Suite versions: `suites/<name>/v<N>.json`. Worth committing so others can run the same suite. */
export const SUITES_DIR = 'suites';
/** Agent configs: `configs/<id>.json` (current) and `configs/<id>/<hash>.json` (every version). */
export const CONFIGS_DIR = 'configs';
/** One directory per run with its record, verdict and raw artifacts. Local only. */
export const RUNS_DIR = 'runs';
/** One baseline per suite: `baselines/<suite>.json`. Points at local runs, so it stays local too. */
export const BASELINES_DIR = 'baselines';
export const RUN_FILE = 'run.json';
export const VERDICT_FILE = 'verdict.json';
/** Full logs of the last `mine --verify`, one directory per commit. Local only. */
export const VERIFY_DIR = 'verify';
/** Verified candidates from the last `mine --verify`. */
export const CANDIDATES_FILE = 'candidates.json';
/** The suite being drafted, edited by hand between `suite draft` and `suite save`. */
export const DRAFT_FILE = 'draft.json';

/** Standard artifact names inside a run directory. */
export const RUN_ARTIFACTS = {
  diff: 'diff.patch',
  trace: 'agent-output.log',
  testLog: 'test.log',
  buildLog: 'build.log',
  regressionLog: 'regression.log',
  referenceLog: 'reference.log',
} as const;

export function dokiDir(repo: string): string {
  return join(repo, DOKI_DIR);
}

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function runDir(repo: string, runId: string): string {
  if (!RUN_ID_PATTERN.test(runId) || runId.includes('..')) throw new Error(`invalid run id "${runId}"`);
  return join(repo, DOKI_DIR, RUNS_DIR, runId);
}

/** A sortable, collision-resistant run id such as `2026-12-16-a1b2c3`. */
export function newRunId(now: Date = new Date()): string {
  return `${now.toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;
}
