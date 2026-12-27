import { suspectTaskIds, type RegressRules, type RunSelection, type TaskType } from '@doki/schema';
import { aggregate, buildScorecard, taskScores, type Aggregate, type RunResult, type Scorecard } from './scorecard.ts';

export const DEFAULT_REGRESS_RULES: Required<RegressRules> = { maxPassRateDrop: 0.05, maxCostRatio: 1.2, maxRegressedTasks: 2 };

export type RegressRule = 'pass-rate' | 'cost' | 'regressed-tasks';

export interface RegressCheck {
  rule: RegressRule;
  ok: boolean;
  detail: string;
}

export interface RegressReport {
  /** The candidate's runs asked for, when not all of them. */
  selection?: RunSelection;
  /** With a selection: how many of the selected runs were left out because the baseline consists of them. */
  excludedRuns?: number;
  baseline: Scorecard;
  candidate: Scorecard;
  /** Tasks scored on both sides; every comparison below is limited to them. */
  comparedTasks: string[];
  overall: { baseline: Aggregate; candidate: Aggregate };
  byType: { type: TaskType; baseline: Aggregate; candidate: Aggregate }[];
  /** Mostly passing in the baseline (rate >= 50%), mostly failing now. */
  regressedTasks: string[];
  /** Mostly failing in the baseline, mostly passing now. */
  improvedTasks: string[];
  /**
   * Compared tasks both configs failed on every run though most test cases pass (`isSuspectTask`):
   * their tests may check implementation details. Informational; the checks still count them.
   */
  suspectTasks: string[];
  /** Totals over the compared tasks minus the suspect ones; present when there are suspect tasks. */
  withoutSuspect?: { baseline: Aggregate; candidate: Aggregate };
  rules: Required<RegressRules>;
  checks: RegressCheck[];
  passed: boolean;
}

const pct = (rate: number) => `${Math.round(rate * 1000) / 10}%`;
const MOSTLY = 0.5;

/**
 * Compares a candidate with the baseline under the given rules. Pure.
 * Only tasks scored on both sides count, so a task voided by the environment on one side cannot skew the result.
 */
export function compareWithBaseline(
  baseline: { meta: Pick<Scorecard, 'suite' | 'configId' | 'configHash'>; results: readonly RunResult[] },
  candidate: { meta: Pick<Scorecard, 'suite' | 'configId' | 'configHash'>; results: readonly RunResult[] },
  rules: RegressRules = {},
): RegressReport {
  const effective = { ...DEFAULT_REGRESS_RULES, ...rules };
  const scoredTasks = (results: readonly RunResult[]) =>
    new Set(taskScores(results).filter((t) => t.scoredRuns > 0).map((t) => t.taskId));
  const onCandidate = scoredTasks(candidate.results);
  const compared = [...scoredTasks(baseline.results)].filter((id) => onCandidate.has(id)).sort();
  const inCompared = (r: RunResult) => compared.includes(r.task.id);
  const base = baseline.results.filter(inCompared);
  const cand = candidate.results.filter(inCompared);

  const rateOf = (results: readonly RunResult[]) => new Map(taskScores(results).map((t) => [t.taskId, t.passRate ?? 0]));
  const baseRates = rateOf(base);
  const candRates = rateOf(cand);
  const regressedTasks = compared.filter((id) => baseRates.get(id)! >= MOSTLY && candRates.get(id)! < MOSTLY);
  const improvedTasks = compared.filter((id) => baseRates.get(id)! < MOSTLY && candRates.get(id)! >= MOSTLY);
  const suspectTasks = suspectTaskIds([{ tasks: taskScores(base) }, { tasks: taskScores(cand) }]).sort();
  const notSuspect = (r: RunResult) => !suspectTasks.includes(r.task.id);

  const overall = { baseline: aggregate(base), candidate: aggregate(cand) };
  const types = [...new Set(base.map((r) => r.task.type))].sort();
  const checks: RegressCheck[] = [];

  const b = overall.baseline.passRate;
  const c = overall.candidate.passRate;
  if (b === null || c === null) {
    checks.push({ rule: 'pass-rate', ok: false, detail: 'no task was scored on both sides' });
  } else {
    const drop = b - c;
    checks.push({
      rule: 'pass-rate',
      ok: drop <= effective.maxPassRateDrop + 1e-9,
      detail: `pass rate ${pct(c)} vs baseline ${pct(b)} (allowed drop ${pct(effective.maxPassRateDrop)})`,
    });
  }

  const bc = overall.baseline.avgCostUsd;
  const cc = overall.candidate.avgCostUsd;
  if (bc === undefined || cc === undefined || bc === 0) {
    checks.push({ rule: 'cost', ok: true, detail: 'not compared: cost is not reported on both sides' });
  } else {
    const ratio = cc / bc;
    checks.push({
      rule: 'cost',
      ok: ratio <= effective.maxCostRatio + 1e-9,
      detail: `average cost ${ratio.toFixed(2)}x the baseline (allowed ${effective.maxCostRatio}x)`,
    });
  }

  checks.push({
    rule: 'regressed-tasks',
    ok: regressedTasks.length <= effective.maxRegressedTasks,
    detail: `${regressedTasks.length} regressed task(s) (allowed ${effective.maxRegressedTasks})`,
  });

  return {
    baseline: buildScorecard(baseline.meta, baseline.results),
    candidate: buildScorecard(candidate.meta, candidate.results),
    comparedTasks: compared,
    overall,
    byType: types.map((type) => ({
      type,
      baseline: aggregate(base.filter((r) => r.task.type === type)),
      candidate: aggregate(cand.filter((r) => r.task.type === type)),
    })),
    regressedTasks,
    improvedTasks,
    suspectTasks,
    ...(suspectTasks.length > 0
      ? { withoutSuspect: { baseline: aggregate(base.filter(notSuspect)), candidate: aggregate(cand.filter(notSuspect)) } }
      : {}),
    rules: effective,
    checks,
    passed: checks.every((check) => check.ok),
  };
}
