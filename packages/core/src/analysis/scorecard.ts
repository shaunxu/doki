import type { Difficulty, Run, Task, TaskType, Verdict } from '@doki/schema';

/** One run with its verdict and task, the unit every analysis works on. */
export interface RunResult {
  run: Run;
  verdict: Verdict;
  task: Task;
}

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

const scored = (r: RunResult) => r.verdict.outcome !== 'void';
const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined);

export function aggregate(results: readonly RunResult[]): Aggregate {
  const counted = results.filter(scored);
  const passedRuns = counted.filter((r) => r.verdict.outcome === 'passed').length;
  const byTask = new Map<string, RunResult[]>();
  for (const r of counted) byTask.set(r.task.id, [...(byTask.get(r.task.id) ?? []), r]);
  const stableTasks = [...byTask.values()].filter((rs) => rs.every((r) => r.verdict.outcome === 'passed')).length;
  const avgCostUsd = average(counted.flatMap((r) => (r.verdict.metrics.costUsd !== undefined ? [r.verdict.metrics.costUsd] : [])));
  const avgDurationMs = average(counted.map((r) => r.verdict.metrics.durationMs));
  return {
    tasks: byTask.size,
    runs: results.length,
    scoredRuns: counted.length,
    passedRuns,
    passRate: counted.length ? passedRuns / counted.length : null,
    stableTasks,
    ...(avgCostUsd !== undefined ? { avgCostUsd } : {}),
    ...(avgDurationMs !== undefined ? { avgDurationMs } : {}),
    warnings: counted.reduce((n, r) => n + r.verdict.warnings.length, 0),
  };
}

export function taskScores(results: readonly RunResult[]): TaskScore[] {
  const byTask = new Map<string, RunResult[]>();
  for (const r of results) byTask.set(r.task.id, [...(byTask.get(r.task.id) ?? []), r]);
  return [...byTask.values()].map((rs) => {
    const task = rs[0]!.task;
    const a = aggregate(rs);
    return {
      taskId: task.id,
      type: task.type,
      difficulty: task.difficulty,
      runs: a.runs,
      scoredRuns: a.scoredRuns,
      passedRuns: a.passedRuns,
      passRate: a.passRate,
    };
  });
}

export function byType(results: readonly RunResult[]): Scorecard['byType'] {
  const types = [...new Set(results.map((r) => r.task.type))].sort();
  return types.map((type) => ({ type, score: aggregate(results.filter((r) => r.task.type === type)) }));
}

/** Pure: everything comes from the given runs; they should share one suite version and config version. */
export function buildScorecard(
  meta: Pick<Scorecard, 'suite' | 'configId' | 'configHash'>,
  results: readonly RunResult[],
): Scorecard {
  return { ...meta, overall: aggregate(results), byType: byType(results), tasks: taskScores(results) };
}
