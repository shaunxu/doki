import type { RunArtifacts } from './run.ts';
import type { Difficulty, TaskType } from './task.ts';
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

/** Everything a report shows: per suite version, the scorecard of every config that ran it. */
export interface ReportData {
  generatedAt: string;
  suites: {
    suite: { name: string; version: number };
    /** Config id of the suite's baseline, when it is on this version. */
    baselineConfigId?: string;
    scorecards: Scorecard[];
  }[];
}
