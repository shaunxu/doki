import { describe, expect, it } from 'vitest';
import type { Run } from '@doki/schema';
import { judgeRun, metricsOf } from './judge.ts';

const ok = { exitCode: 0, timedOut: false, durationMs: 10 };
const bad = { exitCode: 1, timedOut: false, durationMs: 10 };
const hung = { exitCode: null, timedOut: true, durationMs: 10 };

const run = (overrides: Partial<Run> = {}): Run => ({
  id: 'r1',
  taskId: 't',
  suite: { name: 's', version: 1 },
  configId: 'c',
  configHash: 'a'.repeat(64),
  attempt: 1,
  status: 'completed',
  exitCode: 0,
  startedAt: '2026-12-17T00:00:00Z',
  durationMs: 5000,
  agentDurationMs: 4000,
  acceptance: ok,
  reference: { acceptance: true },
  artifacts: { diff: 'diff.patch' },
  env: { doki: '0', node: 'v24', platform: 'linux-x64' },
  ...overrides,
});

const judged = (overrides: Partial<Run>) => {
  const v = judgeRun(run(overrides));
  return { outcome: v.outcome, failures: v.failures, warnings: v.warnings.map((w) => w.code) };
};

describe('judgeRun: layer 1 gates', () => {
  it('passes a clean run', () => {
    expect(judged({})).toEqual({ outcome: 'passed', failures: [], warnings: [] });
  });

  it('fails when the acceptance tests fail, time out or never ran', () => {
    expect(judged({ acceptance: bad }).failures).toEqual(['tests-failed']);
    expect(judged({ acceptance: hung }).failures).toEqual(['tests-failed']);
    const { acceptance: _, ...noTests } = run();
    expect(judgeRun(noTests).failures).toEqual(['tests-failed']);
  });

  it('fails a run that did not end normally, even if the tests pass', () => {
    expect(judged({ status: 'timeout' }).failures).toEqual(['timeout']);
    expect(judged({ status: 'failed', exitCode: 1 }).failures).toEqual(['agent-error']);
    expect(judged({ status: 'timeout', acceptance: bad }).failures).toEqual(['timeout', 'tests-failed']);
  });

  it('fails a broken build or broken existing tests when the reference passes them', () => {
    const reference = { acceptance: true, build: true, regression: true };
    expect(judged({ reference, build: bad }).failures).toEqual(['build-failed']);
    expect(judged({ reference, regression: hung }).failures).toEqual(['existing-tests-broken']);
    expect(judged({ reference, build: ok, regression: ok }).outcome).toBe('passed');
  });

  it('does not blame failing new tests on the existing ones', () => {
    const reference = { acceptance: true, regression: true };
    expect(judged({ reference, acceptance: bad, regression: bad }).failures).toEqual(['tests-failed']);
  });

  it('only warns when the reference fails the same build or regression check', () => {
    const reference = { acceptance: true, build: false, regression: false };
    expect(judged({ reference, build: bad, regression: bad })).toEqual({
      outcome: 'passed',
      failures: [],
      warnings: ['build-fails-at-reference', 'regression-fails-at-reference'],
    });
  });

  it('warns when the reference was not checked', () => {
    const { reference: _, ...unchecked } = run();
    expect(judgeRun(unchecked)).toMatchObject({ outcome: 'passed', warnings: [{ code: 'reference-unchecked' }] });
  });
});

describe('judgeRun: not scored', () => {
  it('voids runs whose reference solution fails here', () => {
    expect(judged({ reference: { acceptance: false }, status: 'error' })).toEqual({ outcome: 'void', failures: [], warnings: ['environment'] });
  });

  it('voids runs doki could not carry out', () => {
    const v = judgeRun(run({ status: 'error', error: 'setup command exited with 4' }));
    expect(v).toMatchObject({ outcome: 'void', failures: [] });
    expect(v.warnings[0]?.message).toContain('setup command exited with 4');
  });
});

describe('metricsOf: layer 3', () => {
  it('reports agent time, cost, tokens, turns and tool calls', () => {
    const r = run({ costUsd: 0.25, tokens: { input: 10, output: 5, cacheRead: 100, cacheWrite: 20 }, turns: 4, toolCalls: 7 });
    expect(metricsOf(r)).toEqual({ durationMs: 4000, costUsd: 0.25, totalTokens: 135, turns: 4, toolCalls: 7 });
    const { agentDurationMs: _, ...noAgent } = run();
    expect(metricsOf(noAgent)).toEqual({ durationMs: 5000 });
  });
});
