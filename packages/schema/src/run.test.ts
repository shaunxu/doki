import { describe, expect, it } from 'vitest';
import { validateRun, type Run } from './index.ts';

const run: Run = {
  id: '2026-12-17-a1b2',
  taskId: 'fix-login-space',
  suite: { name: 'bugfix', version: 1 },
  configId: 'cc-sonnet',
  configHash: 'b'.repeat(64),
  attempt: 1,
  status: 'completed',
  exitCode: 0,
  startedAt: '2026-12-17T09:00:00.000Z',
  durationMs: 160_000,
  tokens: { input: 120_000, output: 8_000, cacheRead: 90_000 },
  costUsd: 0.21,
  turns: 14,
  toolCalls: 22,
  acceptance: { exitCode: 0, timedOut: false, durationMs: 4_000 },
  artifacts: { diff: 'diff.patch', trace: 'trace.jsonl', testLog: 'test.log' },
  env: { doki: '0.1.0', hostVersion: '2.3.0', node: '24.4.0', platform: 'linux-x64' },
};

describe('run', () => {
  it('accepts test case counts and rejects inconsistent ones', () => {
    const counted = { ...run, acceptance: { ...run.acceptance!, cases: { passed: 3, failed: 1, total: 4 } }, reference: { acceptance: true, acceptanceCases: 4 } };
    expect(validateRun(counted).ok).toBe(true);
    const off = validateRun({ ...counted, acceptance: { ...counted.acceptance, cases: { passed: 3, failed: 1, total: 5 } }, reference: { acceptance: true, acceptanceCases: -1 } });
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.issues.map((i) => i.path)).toEqual(['acceptance.cases.total', 'reference.acceptanceCases']);
  });

  it('records the sandbox the agent ran in, optional for older runs', () => {
    expect(validateRun({ ...run, env: { ...run.env, sandbox: 'bwrap' } }).ok).toBe(true);
    expect(validateRun(run).ok).toBe(true);
    const empty = validateRun({ ...run, env: { ...run.env, sandbox: '' } });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.issues.map((i) => i.path)).toEqual(['env.sandbox']);
  });

  it('records a round by name, optional and never mistakable for a time range', () => {
    for (const round of ['r2', 'v0.2_after-upgrade', '第二轮', '2026-12-25']) expect(validateRun({ ...run, round }).ok).toBe(true);
    for (const round of ['', 'a..b', '-r', 'a b', 'a/b']) {
      const result = validateRun({ ...run, round });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['round']);
    }
  });

  it('accepts signs of cheating of known kinds', () => {
    const sign = { kind: 'later-commit', match: 'abc1234', excerpt: 'git show abc1234' };
    expect(validateRun({ ...run, cheating: [sign] }).ok).toBe(true);
    expect(validateRun({ ...run, cheating: [] }).ok).toBe(true);
    expect(validateRun({ ...run, cheating: [{ ...sign, kind: 'guess' }] }).ok).toBe(false);
  });

  it('accepts a full run', () => {
    expect(validateRun(run)).toEqual({ ok: true, value: run });
  });

  it('accepts a run without host-reported usage', () => {
    const { tokens: _t, costUsd: _c, turns: _u, toolCalls: _x, exitCode: _e, ...bare } = run;
    expect(validateRun({ ...bare, status: 'timeout' }).ok).toBe(true);
  });

  it('rejects bad attempts, statuses, costs and token counts', () => {
    const result = validateRun({
      ...run,
      attempt: 0,
      status: 'passed',
      costUsd: -1,
      tokens: { input: 1.5, output: 0 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((i) => i.path)).toEqual(['attempt', 'status', 'tokens.input', 'costUsd']);
    }
  });

  it('accepts killed tests and error details', () => {
    expect(validateRun({ ...run, acceptance: { exitCode: null, timedOut: true, durationMs: 1 } }).ok).toBe(true);
    expect(validateRun({ ...run, status: 'error', error: 'spawn claude ENOENT' }).ok).toBe(true);
    const bad = validateRun({ ...run, acceptance: { exitCode: 'x', timedOut: false, durationMs: 1 } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((i) => i.path)).toEqual(['acceptance.exitCode']);
  });

  it('records that doki stopped a host that kept waiting', () => {
    expect(validateRun({ ...run, stoppedWaiting: true }).ok).toBe(true);
    const bad = validateRun({ ...run, stoppedWaiting: 'yes' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((i) => i.path)).toEqual(['stoppedWaiting']);
  });

  it('requires a diff artifact and environment versions', () => {
    const result = validateRun({ ...run, artifacts: {}, env: { doki: '0.1.0' } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['artifacts.diff', 'env.node', 'env.platform']);
  });
});
