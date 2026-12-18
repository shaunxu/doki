import { describe, expect, it } from 'vitest';
import { validateVerdict, type Verdict } from './index.ts';

const passed: Verdict = {
  runId: '2026-12-17-a1b2',
  outcome: 'passed',
  failures: [],
  warnings: [{ code: 'diff-too-large', message: '3.2x the reference diff' }],
  metrics: { durationMs: 160_000, costUsd: 0.21, totalTokens: 128_000, turns: 14, toolCalls: 22 },
};

describe('verdict', () => {
  it('accepts passing and failing verdicts', () => {
    expect(validateVerdict(passed).ok).toBe(true);
    expect(validateVerdict({ ...passed, outcome: 'failed', failures: ['tests-failed', 'cheating'] }).ok).toBe(true);
    expect(validateVerdict({ ...passed, outcome: 'void', warnings: [{ code: 'environment', message: 'reference fails' }] }).ok).toBe(true);
  });

  it('keeps the test case pass rate between 0 and 1', () => {
    expect(validateVerdict({ ...passed, metrics: { ...passed.metrics, casePassRate: 0.5 } }).ok).toBe(true);
    expect(validateVerdict({ ...passed, metrics: { ...passed.metrics, casePassRate: 1.5 } }).ok).toBe(false);
    expect(validateVerdict({ ...passed, metrics: { ...passed.metrics, casePassRate: -0.1 } }).ok).toBe(false);
  });

  it('rejects unknown failure reasons', () => {
    const result = validateVerdict({ ...passed, outcome: 'failed', failures: ['flaky'] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.path).toBe('failures[0]');
  });

  it('keeps the outcome and failures consistent', () => {
    expect(validateVerdict({ ...passed, failures: ['timeout'] })).toEqual({
      ok: false,
      issues: [{ path: 'failures', message: 'must be empty when the outcome is passed' }],
    });
    expect(validateVerdict({ ...passed, outcome: 'failed' })).toEqual({
      ok: false,
      issues: [{ path: 'failures', message: 'must name at least one reason when the outcome is failed' }],
    });
  });

  it('requires duration and rejects negative metrics', () => {
    const result = validateVerdict({ ...passed, metrics: { costUsd: -0.1 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['metrics.durationMs', 'metrics.costUsd']);
  });
});
