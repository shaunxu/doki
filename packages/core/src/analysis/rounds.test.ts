import { afterEach, describe, expect, it } from 'vitest';
import { formatTime, type AgentConfig, type Run, type Suite, type Task } from '@doki/schema';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { openLedger } from '../ledger/ledger.ts';
import { collectReport } from './service.ts';

const task = (id: string): Task => ({
  id,
  baseCommit: 'a'.repeat(7),
  referenceCommit: 'b'.repeat(7),
  prompt: 'p',
  type: 'bugfix',
  difficulty: 'easy',
  testFiles: ['t'],
  testCommand: 't',
});
const suite: Suite = { name: 's', version: 1, createdAt: '2026-12-01T00:00:00Z', tasks: [task('a'), task('b')] };

describe('collectReport: rounds', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  /** Records runs given as [config, task, passed, day, round]. */
  async function record(runs: readonly [config: string | AgentConfig, taskId: string, passed: boolean, day: number, round?: string][]) {
    repo = await createTempRepo([{ message: 'chore: init', files: { 'a.txt': 'a' } }]);
    const ledger = openLedger(repo.path);
    ledger.saveSuite(suite);
    ledger.saveSuite({ ...suite, name: 'other' });
    for (const [i, [given, taskId, passed, day, round]] of runs.entries()) {
      const config = typeof given === 'string' ? { id: given, adapter: 'fake' } : given;
      const run: Run = {
        id: `2026-12-${String(day).padStart(2, '0')}-${i}`,
        taskId,
        suite: { name: 's', version: 1 },
        configId: config.id,
        configHash: ledger.saveConfig(config),
        attempt: 1,
        ...(round !== undefined ? { round } : {}),
        status: 'completed',
        exitCode: 0,
        startedAt: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`,
        durationMs: 1000,
        acceptance: { exitCode: passed ? 0 : 1, timedOut: false, durationMs: 1 },
        artifacts: { diff: 'diff.patch' },
        env: { doki: '0', node: 'v24', platform: 'linux-x64' },
      };
      ledger.saveRun(run);
    }
    ledger.close();
    return repo.path;
  }
  const totals = (path: string, options: Parameters<typeof collectReport>[1]) =>
    collectReport(path, options).suites[0]!.scorecards.map((c) => [c.configId, c.overall.passedRuns, c.overall.scoredRuns]);

  it('counts every run by default and names the rounds among them', async () => {
    const path = await record([['x', 'a', true, 1], ['x', 'a', false, 2, 'r1'], ['x', 'b', true, 3, 'r2']]);
    const data = collectReport(path);
    expect(data).not.toHaveProperty('selection');
    expect(data).not.toHaveProperty('against');
    expect(data.suites[0]).not.toHaveProperty('comparison');
    expect(data.suites[0]!.rounds).toEqual(['r1', 'r2']);
    expect(totals(path, {})).toEqual([['x', 2, 3]]);
  });

  it('counts one round: every config in it, and runs added to it later', async () => {
    const path = await record([
      ['x', 'a', true, 1, 'r1'],
      ['y', 'a', false, 2, 'r1'],
      ['x', 'a', false, 3, 'r2'],
      ['x', 'b', true, 4, 'r1'], // finishes the interrupted round
    ]);
    expect(totals(path, { select: { round: 'r1' } })).toEqual([['x', 2, 2], ['y', 0, 1]]);
    expect(collectReport(path, { select: { round: 'r1' } })).toMatchObject({ selection: { round: 'r1' }, suites: [{ rounds: ['r1'] }] });
  });

  it('selects runs without a round by time, from since up to but not including until', async () => {
    const path = await record([['x', 'a', true, 1], ['x', 'a', true, 2], ['x', 'a', false, 3]]);
    const at = (day: number) => `2026-12-0${day}T10:00:00.000Z`;
    expect(totals(path, { select: { since: at(2) } })).toEqual([['x', 1, 2]]);
    expect(totals(path, { select: { until: at(2) } })).toEqual([['x', 1, 1]]);
    expect(totals(path, { select: { since: at(2), until: at(3) } })).toEqual([['x', 1, 1]]);
    expect(collectReport(path).suites[0]).not.toHaveProperty('rounds');
  });

  it('compares two selections on the tasks scored in both and reports uneven ones', async () => {
    const path = await record([
      ['x', 'a', true, 1],
      ['x', 'b', true, 1],
      ['gone', 'a', true, 1],
      ['x', 'a', false, 2, 'r2'],
    ]);
    const [entry] = collectReport(path, { select: { round: 'r2' }, against: { until: '2026-12-02T00:00:00Z' } }).suites;
    expect(entry!.scorecards.map((c) => c.configId)).toEqual(['x']);
    const [gone, x] = entry!.comparison!;
    expect(gone).toMatchObject({ configId: 'gone', comparedTasks: 0, configChanged: false });
    expect(x).toMatchObject({
      configId: 'x',
      comparedTasks: 1,
      before: { passedRuns: 1, scoredRuns: 1 },
      after: { passedRuns: 0, scoredRuns: 1 },
      changedTasks: [{ taskId: 'a', before: { passedRuns: 1, scoredRuns: 1 }, after: { passedRuns: 0, scoredRuns: 1 } }],
      unevenTasks: [{ taskId: 'b', before: { passedRuns: 1, scoredRuns: 1 }, after: { passedRuns: 0, scoredRuns: 0 } }],
    });
  });

  it('does not call an equal pass rate over more runs a change', async () => {
    const path = await record([['x', 'a', true, 1, 'r1'], ['x', 'a', true, 2, 'r2'], ['x', 'a', true, 3, 'r2']]);
    const [x] = collectReport(path, { select: { round: 'r2' }, against: { round: 'r1' } }).suites[0]!.comparison!;
    expect(x!.changedTasks).toEqual([]);
    expect(x!.unevenTasks.map((t) => t.taskId)).toEqual(['a']);
  });

  it('uses the config version of each side and says when it changed', async () => {
    const edited: AgentConfig = { id: 'x', adapter: 'fake', model: 'new' };
    const path = await record([['x', 'a', true, 1, 'r1'], [edited, 'a', false, 2, 'r2']]);
    const [x] = collectReport(path, { select: { round: 'r2' }, against: { round: 'r1' } }).suites[0]!.comparison!;
    expect(x).toMatchObject({ configChanged: true, before: { passedRuns: 1 }, after: { passedRuns: 0 } });
    // Selecting the old round shows the old version, though the config has a newer one.
    expect(totals(path, { select: { round: 'r1' } })).toEqual([['x', 1, 1]]);
  });

  it('explains selections that match nothing, overlap or are incomplete', async () => {
    const path = await record([['x', 'a', true, 1], ['x', 'a', true, 2, 'r1'], ['x', 'a', true, 3, 'r2']]);
    expect(() => collectReport(path, { select: { round: 'nope' } })).toThrow('no runs match round "nope"; rounds with runs: r1, r2');
    expect(() => collectReport(path, { suite: 'other', select: { round: 'r1' } })).toThrow('rounds with runs: none (name one with doki run --round)');
    expect(() => collectReport(path, { select: { since: '2027-01-01T00:00:00Z' } })).toThrow(`no runs match runs started from ${formatTime('2027-01-01T00:00:00Z')}`);
    expect(() => collectReport(path, { select: { round: 'r1' }, against: { round: 'nope' } })).toThrow('no runs match round "nope"');
    expect(() => collectReport(path, { select: { round: 'r1' }, against: { until: '2026-12-03T00:00:00Z' } })).toThrow(/share 1 run\(s\)/);
    expect(() => collectReport(path, { against: { round: 'r1' } })).toThrow('also select the runs to compare');
    expect(() => collectReport(path, { select: { since: 'soon' } })).toThrow('invalid time range');
  });
});
