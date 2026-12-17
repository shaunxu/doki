import { describe, expect, it } from 'vitest';
import { validateBaseline, validateProjectConfig } from './index.ts';

describe('baseline', () => {
  const baseline = {
    suite: { name: 'bugfix', version: 2 },
    configId: 'cc',
    configHash: 'a'.repeat(64),
    createdAt: '2026-12-17T00:00:00Z',
    runIds: ['r1', 'r2'],
  };

  it('accepts a baseline and rejects one without runs', () => {
    expect(validateBaseline(baseline).ok).toBe(true);
    const result = validateBaseline({ ...baseline, runIds: [], suite: { name: 'bugfix', version: 0 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['suite.version', 'runIds']);
  });

  it('validates regress rules in the project config', () => {
    expect(validateProjectConfig({ regress: { maxPassRateDrop: 0.1, maxCostRatio: 1.5, maxRegressedTasks: 0 } }).ok).toBe(true);
    const result = validateProjectConfig({ regress: { maxPassRateDrop: -1, maxRegressedTasks: 1.5, other: 1 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['regress.maxPassRateDrop', 'regress.maxRegressedTasks', 'regress.other']);
  });
});
