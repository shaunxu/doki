import { describe, expect, it } from 'vitest';
import type { Run } from '@doki/schema';
import { estimateRuns, type EstimateBasis, type EstimateInput } from './estimate.ts';

const earlier = (basis: EstimateBasis, taskId: string, costUsd: number | undefined, durationMs: number, extra: Partial<Run> = {}): EstimateInput['history'][number] => ({
  basis,
  run: {
    id: 'r',
    taskId,
    suite: { name: 's', version: 1 },
    configId: 'c',
    configHash: 'a'.repeat(64),
    attempt: 1,
    status: 'completed',
    startedAt: '2026-12-01T00:00:00Z',
    durationMs,
    agentDurationMs: durationMs - 10,
    ...(costUsd !== undefined ? { costUsd } : {}),
    artifacts: { diff: 'diff.patch' },
    env: { doki: '0', node: 'v24', platform: 'linux-x64' },
    ...extra,
  },
});
const estimate = (history: EstimateInput['history'], options: Partial<EstimateInput> = {}) =>
  estimateRuns({ suite: 's@v1', configId: 'c', taskIds: ['a', 'b'], repeat: 3, checkReference: false, history, ...options });

describe('estimateRuns', () => {
  it('adds up the average of each task, times the attempts', () => {
    const result = estimate([earlier('same-config', 'a', 1, 100), earlier('same-config', 'a', 3, 300), earlier('same-config', 'b', 10, 1000)]);
    expect(result).toEqual({
      suite: 's@v1',
      configId: 'c',
      tasks: 2,
      repeat: 3,
      runs: 6,
      costUsd: 36,
      durationMs: 3600,
      basis: { 'same-config': 3, 'same-host': 0, 'other-host': 0 },
      tasksWithoutHistory: 0,
    });
  });

  it('adds one reference check per task, as long as a run without its agent', () => {
    const history = [earlier('same-config', 'a', 1, 100), earlier('same-config', 'b', 1, 100, { agentDurationMs: 70 })];
    expect(estimate(history, { checkReference: true }).durationMs).toBe(600 + 10 + 30);
  });

  it('uses only the closest runs of each task', () => {
    const result = estimate([
      earlier('same-config', 'a', 1, 100),
      earlier('same-host', 'a', 50, 5000),
      earlier('other-host', 'b', 70, 7000),
      earlier('same-host', 'b', 2, 200),
    ]);
    expect(result).toMatchObject({ costUsd: 9, durationMs: 900, basis: { 'same-config': 1, 'same-host': 1, 'other-host': 0 } });
  });

  it('assumes tasks that never ran are average', () => {
    expect(estimate([earlier('other-host', 'a', 2, 200)])).toMatchObject({ costUsd: 12, durationMs: 1200, tasksWithoutHistory: 1 });
  });

  it('gives no numbers without earlier runs of the tasks, or only failed attempts to run', () => {
    for (const history of [[], [earlier('same-config', 'other', 1, 100)], [earlier('same-config', 'a', undefined, 5, { status: 'error' })]]) {
      const result = estimate(history);
      expect(result).toMatchObject({ runs: 6, tasksWithoutHistory: 2 });
      expect(result).not.toHaveProperty('costUsd');
      expect(result).not.toHaveProperty('durationMs');
    }
  });

  it('gives a time but no cost when the host reported none', () => {
    const result = estimate([earlier('same-config', 'a', undefined, 100), earlier('same-config', 'b', undefined, 100)]);
    expect(result.durationMs).toBe(600);
    expect(result).not.toHaveProperty('costUsd');
    // Some runs with a cost are enough.
    expect(estimate([earlier('same-config', 'a', undefined, 100), earlier('same-config', 'a', 1, 100)]).costUsd).toBe(6);
  });
});
