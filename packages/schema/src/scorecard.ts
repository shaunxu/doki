import type { Difficulty, TaskType } from './task.ts';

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

export interface TaskScore {
  taskId: string;
  type: TaskType;
  difficulty: Difficulty;
  runs: number;
  scoredRuns: number;
  passedRuns: number;
  passRate: number | null;
  avgCasePassRate?: number;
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
