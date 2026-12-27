import type { RunArtifacts } from './run.ts';
import type { Difficulty, TaskType } from './task.ts';
import { formatTime } from './time.ts';
import type { FailureReason, VerdictOutcome } from './verdict.ts';

// Derived data: computed by @doki/core from runs and verdicts, rendered by reports and UIs.

/** Totals over a set of runs. Rates and averages only count scored runs (void runs are excluded). */
export interface Aggregate {
  /** Tasks with at least one scored run. */
  tasks: number;
  runs: number;
  scoredRuns: number;
  passedRuns: number;
  /** passedRuns / scoredRuns; null without scored runs. */
  passRate: number | null;
  /** Tasks whose scored runs all passed. */
  stableTasks: number;
  /** Average over scored runs that report a cost. */
  avgCostUsd?: number;
  /** Average agent time over scored runs. */
  avgDurationMs?: number;
  /** Average share of passing acceptance test cases, over scored runs whose test output could be counted. */
  avgCasePassRate?: number;
  /** Quality warnings on scored runs. */
  warnings: number;
}

/** One run as reports show it: its verdict and where its artifacts are. */
export interface RunSummary {
  runId: string;
  attempt: number;
  outcome: VerdictOutcome;
  failures: FailureReason[];
  /** Codes of the verdict's warnings, e.g. "tests-passed-after-timeout". */
  warnings: string[];
  /** Agent time (see VerdictMetrics). */
  durationMs: number;
  costUsd?: number;
  casePassRate?: number;
  /** File names inside the run's directory, `.doki/runs/<runId>/`. */
  artifacts: RunArtifacts;
}

export interface TaskScore {
  taskId: string;
  type: TaskType;
  difficulty: Difficulty;
  runs: number;
  scoredRuns: number;
  passedRuns: number;
  passRate: number | null;
  avgCasePassRate?: number;
  /** Every run of the task, in attempt order. */
  results: RunSummary[];
}

/** How one config did on one suite version. */
export interface Scorecard {
  suite: { name: string; version: number };
  configId: string;
  configHash: string;
  overall: Aggregate;
  /** Only types present in the suite. */
  byType: { type: TaskType; score: Aggregate }[];
  tasks: TaskScore[];
}

/** Which runs to count: those of a round, those started in a time range, or both. Empty means every run. */
export interface RunSelection {
  round?: string;
  /** ISO 8601; runs started at or after it. */
  since?: string;
  /** ISO 8601; runs started before it. */
  until?: string;
}

/**
 * e.g. `round "r2"` or `runs started from 2026-12-24 00:00 (UTC+08:00) until 2026-12-25 00:00 (UTC+08:00)`.
 * Times are local unless a time zone is given (see `formatTime`).
 */
export function describeSelection({ round, since, until }: RunSelection, timeZone?: string): string {
  const time = [
    ...(since !== undefined ? [`from ${formatTime(since, timeZone)}`] : []),
    ...(until !== undefined ? [`until ${formatTime(until, timeZone)}`] : []),
  ].join(' ');
  if (round === undefined) return time ? `runs started ${time}` : 'all runs';
  return `round "${round}"${time ? ` (runs started ${time})` : ''}`;
}

/** Passed and scored runs of a task on one side of a comparison. */
export interface PassCount {
  passedRuns: number;
  scoredRuns: number;
}

/** A task that differs between the two sides of a comparison. */
export interface TaskChange {
  taskId: string;
  before: PassCount;
  after: PassCount;
}

/** How one config did in one selection of runs compared with another. */
export interface ConfigComparison {
  configId: string;
  /** The config itself was edited in between, so differences may come from that. */
  configChanged: boolean;
  /** Tasks scored on both sides; the totals and `changedTasks` are limited to them. */
  comparedTasks: number;
  before: Aggregate;
  after: Aggregate;
  /** Compared tasks whose pass rate changed. */
  changedTasks: TaskChange[];
  /** Tasks with a different number of scored runs on the two sides, e.g. because a round was not finished. */
  unevenTasks: TaskChange[];
}

/** Everything a report shows: per suite version, the scorecard of every config that ran it. */
export interface ReportData {
  generatedAt: string;
  /** The runs counted, when not all of them. */
  selection?: RunSelection;
  /** The runs they are compared with; each suite then has a `comparison`. */
  against?: RunSelection;
  suites: {
    suite: { name: string; version: number };
    /** Config id of the suite's baseline, when it is on this version. */
    baselineConfigId?: string;
    /** Named rounds among the counted runs, in order of their first run; absent when there are none. */
    rounds?: string[];
    scorecards: Scorecard[];
    /** Per config that ran on either side, sorted by id. */
    comparison?: ConfigComparison[];
  }[];
}

/** A task every config fails on every run, though most test cases pass, may test details rather than behaviour. */
export const SUSPECT_CASE_PASS_RATE = 0.8;

/**
 * A suspect task: every config that scored it failed every scored run, yet the average share of passing
 * test cases is at least `SUSPECT_CASE_PASS_RATE`. Its tests may depend on implementation details
 * (call counts, exact arguments), so a different correct solution fails too.
 * `scores` holds the task's score under each config (undefined where it did not run).
 */
export function isSuspectTask(scores: readonly (Pick<TaskScore, 'scoredRuns' | 'passedRuns' | 'avgCasePassRate'> | undefined)[]): boolean {
  const known = scores.filter((s) => s !== undefined && s.scoredRuns > 0);
  if (known.length === 0 || known.some((s) => s!.passedRuns > 0)) return false;
  const rates = known.flatMap((s) => (s!.avgCasePassRate !== undefined ? [s!.avgCasePassRate] : []));
  return rates.length > 0 && rates.reduce((a, b) => a + b, 0) / rates.length >= SUSPECT_CASE_PASS_RATE;
}

/** Ids of the suspect tasks (see `isSuspectTask`) across the given configs' task scores, in first-seen order. */
export function suspectTaskIds(configs: readonly { tasks: readonly TaskScore[] }[]): string[] {
  const ids = [...new Set(configs.flatMap((c) => c.tasks.map((t) => t.taskId)))];
  return ids.filter((id) => isSuspectTask(configs.map((c) => c.tasks.find((t) => t.taskId === id))));
}
