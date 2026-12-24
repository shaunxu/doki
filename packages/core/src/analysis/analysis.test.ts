import { describe, expect, it } from 'vitest';
import type { Run, Task, TaskType, Verdict, VerdictOutcome } from '@doki/schema';
import { compareWithBaseline } from './regress.ts';
import { buildScorecard, type RunResult } from './scorecard.ts';

const task = (id: string, type: TaskType = 'bugfix'): Task => ({
  id,
  baseCommit: 'a'.repeat(7),
  referenceCommit: 'b'.repeat(7),
  prompt: 'p',
  type,
  difficulty: 'easy',
  testFiles: ['t'],
  testCommand: 't',
});

let n = 0;
/** One run of `t` with the given outcome, cost and agent time. */
const result = (t: Task, outcome: VerdictOutcome, costUsd?: number, durationMs = 1000, warnings = 0): RunResult => {
  const id = `r${++n}`;
  const verdict: Verdict = {
    runId: id,
    outcome,
    failures: outcome === 'failed' ? ['tests-failed'] : [],
    warnings: Array.from({ length: warnings }, () => ({ code: 'w', message: 'w' })),
    metrics: { durationMs, ...(costUsd !== undefined ? { costUsd } : {}) },
  };
  return { task: t, verdict, run: { id, taskId: t.id } as Run };
};

const meta = (configId: string) => ({ suite: { name: 's', version: 1 }, configId, configHash: 'c'.repeat(64) });
const [a, b, c, d] = [task('a'), task('b'), task('c', 'feature'), task('d', 'feature')];

describe('buildScorecard: test cases', () => {
  it('averages the test case pass rate over scored runs that report it', () => {
    const withRate = (r: RunResult, casePassRate: number) => ({ ...r, verdict: { ...r.verdict, metrics: { ...r.verdict.metrics, casePassRate } } });
    const card = buildScorecard(meta('x'), [
      withRate(result(a, 'passed'), 1),
      withRate(result(a, 'failed'), 0.5),
      result(b, 'failed'),
      withRate(result(b, 'void'), 0),
    ]);
    expect(card.overall.avgCasePassRate).toBe(0.75);
    expect(card.tasks.find((t) => t.taskId === 'a')?.avgCasePassRate).toBe(0.75);
    expect(card.tasks.find((t) => t.taskId === 'b')).not.toHaveProperty('avgCasePassRate');
  });
});

describe('buildScorecard: runs per task', () => {
  it('lists every run of a task in attempt order, with its verdict and artifacts', () => {
    const at = (r: RunResult, attempt: number): RunResult => ({
      ...r,
      run: { ...r.run, attempt, artifacts: { diff: 'diff.patch', testLog: 'test.log' } },
      verdict: { ...r.verdict, warnings: attempt === 2 ? [{ code: 'tests-passed-after-timeout', message: 'm' }] : [] },
    });
    const second = at(result(a, 'failed', 0.2, 500), 2);
    const first = at(result(a, 'passed', 0.1, 400), 1);
    const [score] = buildScorecard(meta('x'), [second, first]).tasks;
    expect(score!.results).toEqual([
      { runId: first.run.id, attempt: 1, outcome: 'passed', failures: [], warnings: [], durationMs: 400, costUsd: 0.1, artifacts: { diff: 'diff.patch', testLog: 'test.log' } },
      {
        runId: second.run.id,
        attempt: 2,
        outcome: 'failed',
        failures: ['tests-failed'],
        warnings: ['tests-passed-after-timeout'],
        durationMs: 500,
        costUsd: 0.2,
        artifacts: { diff: 'diff.patch', testLog: 'test.log' },
      },
    ]);
  });
});

describe('buildScorecard', () => {
  it('summarizes pass rate, stability, cost, time and warnings over scored runs', () => {
    const card = buildScorecard(meta('x'), [
      result(a, 'passed', 0.1, 1000),
      result(a, 'passed', 0.3, 3000, 1),
      result(b, 'passed', 0.2, 2000),
      result(b, 'failed', undefined, 2000),
      result(c, 'void', 5, 99999, 1),
    ]);
    expect(card.overall).toEqual({
      tasks: 2,
      runs: 5,
      scoredRuns: 4,
      passedRuns: 3,
      passRate: 0.75,
      stableTasks: 1,
      avgCostUsd: expect.closeTo(0.2, 10),
      avgDurationMs: 2000,
      warnings: 1,
    });
    expect(card.byType.map((t) => [t.type, t.score.passRate])).toEqual([['bugfix', 0.75], ['feature', null]]);
    expect(card.tasks.map((t) => [t.taskId, t.passRate])).toEqual([['a', 1], ['b', 0.5], ['c', null]]);
  });
});

describe('compareWithBaseline', () => {
  const baseline = {
    meta: meta('base'),
    results: [
      result(a, 'passed', 1), result(a, 'passed', 1),
      result(b, 'passed', 1), result(b, 'passed', 1),
      result(c, 'passed', 1), result(c, 'failed', 1),
      result(d, 'failed', 1), result(d, 'failed', 1),
    ],
  };

  it('passes a config that is as good and cheaper', () => {
    const candidate = { meta: meta('new'), results: baseline.results.map((r) => ({ ...r, verdict: { ...r.verdict, metrics: { durationMs: 1, costUsd: 0.5 } } })) };
    const report = compareWithBaseline(baseline, candidate);
    expect(report.passed).toBe(true);
    expect(report.checks.map((x) => x.ok)).toEqual([true, true, true]);
    expect(report.checks[1]!.detail).toBe('average cost 0.50x the baseline (allowed 1.2x)');
    expect(report.rules).toEqual({ maxPassRateDrop: 0.05, maxCostRatio: 1.2, maxRegressedTasks: 2 });
  });

  it('lists regressed and improved tasks and fails each rule it breaks', () => {
    const candidate = {
      meta: meta('new'),
      results: [
        result(a, 'failed', 2), result(a, 'failed', 2),
        result(b, 'failed', 2), result(b, 'passed', 2),
        result(c, 'failed', 2), result(c, 'failed', 2),
        result(d, 'passed', 2), result(d, 'passed', 2),
      ],
    };
    const report = compareWithBaseline(baseline, candidate, { maxRegressedTasks: 1 });
    expect(report.regressedTasks).toEqual(['a', 'c']);
    expect(report.improvedTasks).toEqual(['d']);
    expect(report.overall.baseline.passRate).toBe(0.625);
    expect(report.overall.candidate.passRate).toBe(0.375);
    expect(report.checks).toEqual([
      { rule: 'pass-rate', ok: false, detail: 'pass rate 37.5% vs baseline 62.5% (allowed drop 5%)' },
      { rule: 'cost', ok: false, detail: 'average cost 2.00x the baseline (allowed 1.2x)' },
      { rule: 'regressed-tasks', ok: false, detail: '2 regressed task(s) (allowed 1)' },
    ]);
    expect(report.passed).toBe(false);
    expect(report.byType.map((t) => [t.type, t.baseline.passRate, t.candidate.passRate])).toEqual([
      ['bugfix', 1, 0.25],
      ['feature', 0.25, 0.5],
    ]);
  });

  it('compares only tasks scored on both sides and tolerates missing cost', () => {
    const candidate = {
      meta: meta('new'),
      results: [result(a, 'passed'), result(b, 'passed'), result(c, 'void'), result(d, 'void')],
    };
    const report = compareWithBaseline(baseline, candidate);
    expect(report.comparedTasks).toEqual(['a', 'b']);
    expect(report.overall.baseline.passRate).toBe(1);
    expect(report.checks[1]).toEqual({ rule: 'cost', ok: true, detail: 'not compared: cost is not reported on both sides' });
    expect(report.passed).toBe(true);
  });

  it('fails when nothing can be compared', () => {
    const report = compareWithBaseline(baseline, { meta: meta('new'), results: [result(a, 'void')] });
    expect(report.checks[0]).toEqual({ rule: 'pass-rate', ok: false, detail: 'no task was scored on both sides' });
    expect(report.passed).toBe(false);
  });

  it('names suspect tasks and gives totals without them', () => {
    const withRate = (r: RunResult, casePassRate: number) => ({ ...r, verdict: { ...r.verdict, metrics: { ...r.verdict.metrics, casePassRate } } });
    const base = { meta: meta('base'), results: [result(a, 'passed'), withRate(result(b, 'failed'), 0.9), withRate(result(c, 'failed'), 0.3)] };
    const cand = { meta: meta('new'), results: [result(a, 'passed'), withRate(result(b, 'failed'), 0.8), withRate(result(c, 'failed'), 0.95)] };
    const report = compareWithBaseline(base, cand);
    expect(report.suspectTasks).toEqual(['b']);
    expect(report.withoutSuspect?.baseline.passRate).toBe(0.5);
    expect(report.withoutSuspect?.candidate.passRate).toBe(0.5);
    // The checks still count every compared task.
    expect(report.overall.candidate.passRate).toBeCloseTo(1 / 3);
    expect(compareWithBaseline(baseline, baseline)).toMatchObject({ suspectTasks: [] });
    expect(compareWithBaseline(baseline, baseline)).not.toHaveProperty('withoutSuspect');
  });

  it('allows a drop exactly at the threshold', () => {
    const base = { meta: meta('base'), results: Array.from({ length: 20 }, () => result(a, 'passed')) };
    const cand = { meta: meta('new'), results: [...Array.from({ length: 19 }, () => result(a, 'passed')), result(a, 'failed')] };
    expect(compareWithBaseline(base, cand).checks[0]!.ok).toBe(true);
    expect(compareWithBaseline(base, cand, { maxPassRateDrop: 0.04 }).checks[0]!.ok).toBe(false);
  });
});
