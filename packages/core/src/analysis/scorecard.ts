import type { Aggregate, Run, RunSummary, Scorecard, Task, TaskScore, Verdict } from '@doki/schema';

export type { Aggregate, Scorecard, TaskScore } from '@doki/schema';

/** One run with its verdict and task, the unit every analysis works on. */
export interface RunResult {
  run: Run;
  verdict: Verdict;
  task: Task;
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
  const avgCasePassRate = average(counted.flatMap((r) => (r.verdict.metrics.casePassRate !== undefined ? [r.verdict.metrics.casePassRate] : [])));
  return {
    tasks: byTask.size,
    runs: results.length,
    scoredRuns: counted.length,
    passedRuns,
    passRate: counted.length ? passedRuns / counted.length : null,
    stableTasks,
    ...(avgCostUsd !== undefined ? { avgCostUsd } : {}),
    ...(avgDurationMs !== undefined ? { avgDurationMs } : {}),
    ...(avgCasePassRate !== undefined ? { avgCasePassRate } : {}),
    warnings: counted.reduce((n, r) => n + r.verdict.warnings.length, 0),
  };
}

export function runSummary({ run, verdict }: RunResult): RunSummary {
  const { costUsd, casePassRate } = verdict.metrics;
  return {
    runId: run.id,
    attempt: run.attempt,
    outcome: verdict.outcome,
    failures: verdict.failures,
    warnings: verdict.warnings.map((w) => w.code),
    durationMs: verdict.metrics.durationMs,
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(casePassRate !== undefined ? { casePassRate } : {}),
    artifacts: run.artifacts,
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
      ...(a.avgCasePassRate !== undefined ? { avgCasePassRate: a.avgCasePassRate } : {}),
      results: [...rs].sort((x, y) => x.run.attempt - y.run.attempt).map(runSummary),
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
