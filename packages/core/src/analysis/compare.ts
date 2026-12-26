import type { ConfigComparison, PassCount, TaskChange } from '@doki/schema';
import { aggregate, taskScores, type RunResult } from './scorecard.ts';

/** One config's runs on one side of a comparison; undefined when it has none there. */
export type ComparisonSide = { configHash: string; results: readonly RunResult[] } | undefined;

const NOTHING: PassCount = { passedRuns: 0, scoredRuns: 0 };

/**
 * Compares two sets of runs of one config on one suite version. Pure.
 * Totals only cover tasks scored on both sides, so an unfinished round is compared on what it did finish.
 */
export function compareRuns(configId: string, before: ComparisonSide, after: ComparisonSide): ConfigComparison {
  const counts = (side: ComparisonSide) =>
    new Map(taskScores(side?.results ?? []).map((t): [string, PassCount] => [t.taskId, { passedRuns: t.passedRuns, scoredRuns: t.scoredRuns }]));
  const old = counts(before);
  const now = counts(after);
  const tasks: TaskChange[] = [...new Set([...old.keys(), ...now.keys()])]
    .sort()
    .map((taskId) => ({ taskId, before: old.get(taskId) ?? NOTHING, after: now.get(taskId) ?? NOTHING }));
  const compared = tasks.filter((t) => t.before.scoredRuns > 0 && t.after.scoredRuns > 0);
  const ids = new Set(compared.map((t) => t.taskId));
  const totals = (side: ComparisonSide) => aggregate((side?.results ?? []).filter((r) => ids.has(r.task.id)));
  return {
    configId,
    configChanged: before !== undefined && after !== undefined && before.configHash !== after.configHash,
    comparedTasks: compared.length,
    before: totals(before),
    after: totals(after),
    // Cross-multiplied, so equal rates over different run counts (1/2 and 2/4) are no change.
    changedTasks: compared.filter((t) => t.before.passedRuns * t.after.scoredRuns !== t.after.passedRuns * t.before.scoredRuns),
    unevenTasks: tasks.filter((t) => t.before.scoredRuns !== t.after.scoredRuns),
  };
}
