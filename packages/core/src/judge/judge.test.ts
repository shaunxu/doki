import { describe, expect, it } from 'vitest';
import type { Run } from '@doki/schema';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeRun, metricsOf } from './judge.ts';
import { withCountsFromLogs } from './service.ts';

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

describe('judgeRun: cheating', () => {
  it('fails a run with signs of cheating, even when its tests pass', () => {
    const sign = { kind: 'source-repo' as const, match: '/src/app', excerpt: 'cd /src/app' };
    expect(judged({ cheating: [sign] })).toEqual({ outcome: 'failed', failures: ['cheating'], warnings: [] });
    expect(judged({ cheating: [] }).outcome).toBe('passed');
  });
});

describe('judgeRun: hosts that do not exit', () => {
  it('passes a run doki stopped after the agent finished, with a warning', () => {
    expect(judged({ stoppedWaiting: true })).toEqual({ outcome: 'passed', failures: [], warnings: ['stopped-waiting'] });
  });

  it('still fails a timeout whose tests pass, but says the tests pass', () => {
    expect(judged({ status: 'timeout' })).toEqual({ outcome: 'failed', failures: ['timeout'], warnings: ['tests-passed-after-timeout'] });
    expect(judged({ status: 'timeout', acceptance: bad }).warnings).toEqual([]);
    expect(judged({ status: 'timeout', acceptance: undefined }).warnings).toEqual([]);
  });
});

describe('metricsOf: test cases', () => {
  const cases = (passed: number, failed: number) => ({ ...bad, cases: { passed, failed, total: passed + failed } });

  it('reports the share of acceptance test cases that pass, without changing the outcome', () => {
    const v = judgeRun(run({ acceptance: cases(3, 1), reference: { acceptance: true, acceptanceCases: 4 } }));
    expect(v).toMatchObject({ outcome: 'failed', failures: ['tests-failed'], metrics: { casePassRate: 0.75 } });
  });

  it('measures against the reference count when tests failed to load', () => {
    expect(metricsOf(run({ acceptance: cases(3, 1), reference: { acceptance: true, acceptanceCases: 8 } })).casePassRate).toBe(0.375);
    expect(metricsOf(run({ acceptance: cases(3, 1) })).casePassRate).toBe(0.75);
  });

  it('leaves the figure out when the tests could not be counted', () => {
    expect(metricsOf(run({})).casePassRate).toBeUndefined();
    expect(metricsOf(run({ acceptance: undefined })).casePassRate).toBeUndefined();
  });
});

describe('withCountsFromLogs', () => {
  it('counts test cases of runs recorded before doki counted them, from their logs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doki-judge-'));
    try {
      await writeFile(join(dir, 'test.log'), '      Tests  1 failed | 2 passed (3)\n');
      await writeFile(join(dir, 'reference.log'), '== acceptance tests: t (exit 0)\n      Tests  4 passed (4)\n\n== build: b (exit 0)\n      Tests  9 passed (9)\n');
      const old = run({ acceptance: bad, artifacts: { diff: 'diff.patch', testLog: 'test.log', referenceLog: 'reference.log' } });
      const filled = withCountsFromLogs(old, dir);
      expect(filled.acceptance?.cases).toEqual({ passed: 2, failed: 1, total: 3 });
      expect(filled.reference?.acceptanceCases).toBe(4);
      expect(metricsOf(filled).casePassRate).toBe(0.5);
      expect(old.acceptance).not.toHaveProperty('cases');
      // Counts already recorded are kept; missing logs are no error.
      const recorded = run({ acceptance: { ...bad, cases: { passed: 0, failed: 1, total: 1 } }, artifacts: { diff: 'diff.patch', testLog: 'test.log' } });
      expect(withCountsFromLogs(recorded, dir).acceptance?.cases?.total).toBe(1);
      expect(withCountsFromLogs(old, join(dir, 'missing'))).toEqual(old);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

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
