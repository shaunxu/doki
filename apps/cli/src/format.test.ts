import { describe, expect, it } from 'vitest';
import type { Aggregate, RegressReport, Scorecard } from '@doki/core';
import { formatReport, formatScorecard } from './format.ts';

const agg = (avgCasePassRate?: number): Aggregate => ({
  tasks: 2,
  runs: 2,
  scoredRuns: 2,
  passedRuns: 0,
  passRate: 0,
  stableTasks: 0,
  warnings: 0,
  ...(avgCasePassRate !== undefined ? { avgCasePassRate } : {}),
});
const card = (overall: Aggregate): Scorecard => ({
  suite: { name: 's', version: 1 },
  configId: 'c',
  configHash: 'a'.repeat(64),
  overall,
  byType: [],
  tasks: [],
});

describe('test case pass rate', () => {
  it('appears in the scorecard, or a dash when the tests could not be counted', () => {
    expect(formatScorecard(card(agg(0.456)))).toContain('Test cases    46%  (avg share of acceptance test cases passing)');
    expect(formatScorecard(card(agg()))).toContain('Test cases    -');
  });

  it('is compared with the baseline in the regress report', () => {
    const report = {
      baseline: card(agg(0.3)),
      candidate: card(agg(0.55)),
      comparedTasks: ['a', 'b'],
      overall: { baseline: agg(0.3), candidate: agg(0.55) },
      byType: [],
      regressedTasks: [],
      improvedTasks: [],
      suspectTasks: [],
      checks: [],
      passed: true,
    } as unknown as RegressReport;
    expect(formatReport(report)).toContain('Test cases    55%  (baseline 30%, +25 pts)');
    expect(formatReport(report)).toContain('Suspect       -');
    expect(formatReport(report).join('\n')).not.toContain('Without them');

    const half = { ...agg(), passRate: 0.5 };
    const suspect = { ...report, suspectTasks: ['picky'], withoutSuspect: { baseline: half, candidate: { ...agg(), passRate: 0.75 } } } as RegressReport;
    const lines = formatReport(suspect);
    expect(lines).toContain('Suspect       picky');
    expect(lines).toContain('Without them  75%  (baseline 50%, +25 pts)');
    expect(lines.join('\n')).toContain('Check whether the tests depend on implementation details.');
  });
});
