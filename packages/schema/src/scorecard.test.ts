import { describe, expect, it } from 'vitest';
import { describeSelection, isSuspectTask, suspectTaskIds, type TaskScore } from './index.ts';

const score = (taskId: string, passedRuns: number, scoredRuns: number, avgCasePassRate?: number): TaskScore => ({
  taskId,
  type: 'bugfix',
  difficulty: 'easy',
  runs: scoredRuns,
  scoredRuns,
  passedRuns,
  passRate: scoredRuns ? passedRuns / scoredRuns : null,
  ...(avgCasePassRate !== undefined ? { avgCasePassRate } : {}),
  results: [],
});

describe('suspect tasks', () => {
  it('needs every config to fail every scored run with a high average case pass rate', () => {
    expect(isSuspectTask([score('t', 0, 2, 0.9), score('t', 0, 1, 0.7)])).toBe(true);
    expect(isSuspectTask([score('t', 0, 2, 0.9), score('t', 0, 1, 0.6)])).toBe(false);
    expect(isSuspectTask([score('t', 0, 2, 0.9), score('t', 1, 1, 1)])).toBe(false);
    expect(isSuspectTask([score('t', 0, 2, 0.9), undefined])).toBe(true);
  });

  it('needs counted test cases and scored runs', () => {
    expect(isSuspectTask([score('t', 0, 2)])).toBe(false);
    expect(isSuspectTask([score('t', 0, 0, 1)])).toBe(false);
    expect(isSuspectTask([])).toBe(false);
  });

  it('lists suspect task ids across configs in first-seen order', () => {
    const a = { tasks: [score('ok', 1, 2, 1), score('picky', 0, 2, 0.95), score('hard', 0, 2, 0.2)] };
    const b = { tasks: [score('late', 0, 1, 0.9), score('picky', 0, 2, 0.85), score('ok', 0, 2, 0.9)] };
    expect(suspectTaskIds([a, b])).toEqual(['picky', 'late']);
    expect(suspectTaskIds([])).toEqual([]);
  });
});

describe('describeSelection', () => {
  it('names the round, the time range or both', () => {
    expect(describeSelection({})).toBe('all runs');
    expect(describeSelection({ round: 'r2' })).toBe('round "r2"');
    expect(describeSelection({ since: 'A', until: 'B' })).toBe('runs started from A until B');
    expect(describeSelection({ round: 'r2', until: 'B' })).toBe('round "r2" (runs started until B)');
  });

  it('shows times in the given zone', () => {
    expect(describeSelection({ since: '2026-12-24T16:00:00.000Z', until: '2026-12-25T06:00:00.000Z' }, 'Asia/Shanghai')).toBe(
      'runs started from 2026-12-25 00:00 (UTC+08:00) until 2026-12-25 14:00 (UTC+08:00)',
    );
  });
});
