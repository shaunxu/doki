import { afterEach, describe, expect, it } from 'vitest';
import { formatTime, type AgentConfig, type Run, type Suite, type Task } from '@doki/schema';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { openLedger } from '../ledger/ledger.ts';
import { collectReport, regress, setBaseline } from './service.ts';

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

describe('rounds', () => {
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

  describe('baseline and regress', () => {
    const [r1, r2, r3] = [{ round: 'r1' }, { round: 'r2' }, { round: 'r3' }];
    const on = (configId: string) => ({ suite: 's', configId });

    it('fixes only the selected runs as the baseline', async () => {
      const path = await record([['x', 'a', true, 1], ['x', 'a', false, 2, 'r1'], ['x', 'b', true, 3, 'r2']]);
      const all = setBaseline(path, on('x'));
      expect(all.baseline.runIds).toHaveLength(3);
      expect(all).not.toHaveProperty('selection');

      const round = setBaseline(path, { ...on('x'), select: r1 });
      expect(round).toMatchObject({ selection: r1, baseline: { runIds: ['2026-12-02-1'] }, scorecard: { overall: { runs: 1, passedRuns: 0 } } });
      expect(setBaseline(path, { ...on('x'), select: { until: '2026-12-02T10:00:00Z' } }).baseline.runIds).toEqual(['2026-12-01-0']);
    });

    it('fixes the config version of the selected round, not the newest one', async () => {
      const edited: AgentConfig = { id: 'x', adapter: 'fake', model: 'new' };
      const path = await record([['x', 'a', true, 1, 'r1'], [edited, 'a', false, 2, 'r2']]);
      expect(setBaseline(path, { ...on('x'), select: r1 }).baseline.runIds).toEqual(['2026-12-01-0']);
      expect(setBaseline(path, on('x')).baseline.runIds).toEqual(['2026-12-02-1']);
    });

    it('keeps the old baseline when nothing matches', async () => {
      const path = await record([['x', 'a', true, 1, 'r1'], ['y', 'a', true, 2, 'r2']]);
      setBaseline(path, on('x'));
      expect(() => setBaseline(path, { ...on('x'), select: r2 })).toThrow('no runs of s@v1 with config "x" match round "r2"; rounds with runs: r1');
      expect(() => setBaseline(path, { ...on('z'), select: r1 })).toThrow('no runs of s@v1 with config "z"; run doki run first');
      expect((await regress(path, on('y'))).baseline).toMatchObject({ configId: 'x', overall: { runs: 1 } });
    });

    it('judges only the selected runs of another config', async () => {
      const path = await record([['x', 'a', true, 1, 'r1'], ['y', 'a', true, 1, 'r1'], ['y', 'a', false, 2, 'r2']]);
      setBaseline(path, on('x'));
      const all = await regress(path, on('y'));
      expect(all.overall.candidate).toMatchObject({ passedRuns: 1, scoredRuns: 2 });
      expect(all).not.toHaveProperty('selection');
      expect(all).not.toHaveProperty('excludedRuns');

      expect(await regress(path, { ...on('y'), select: r2 })).toMatchObject({
        selection: r2,
        excludedRuns: 0,
        overall: { baseline: { passedRuns: 1, scoredRuns: 1 }, candidate: { passedRuns: 0, scoredRuns: 1 } },
        passed: false,
      });
      expect((await regress(path, { ...on('y'), select: { until: '2026-12-02T00:00:00Z' } })).passed).toBe(true);
      await expect(regress(path, { ...on('y'), select: r3 })).rejects.toThrow('match round "r3"; rounds with runs: r1, r2');
    });

    it('never compares a run of the baseline with itself', async () => {
      const path = await record([['x', 'a', true, 1, 'r1'], ['x', 'a', false, 2, 'r2']]);
      setBaseline(path, { ...on('x'), select: r1 });
      const report = await regress(path, { ...on('x'), select: { since: '2026-12-01T00:00:00Z' } });
      expect(report).toMatchObject({ excludedRuns: 1, candidate: { overall: { runs: 1, passedRuns: 0 } } });
      await expect(regress(path, { ...on('x'), select: r1 })).rejects.toThrow('all 1 runs of s@v1 with config "x" in round "r1" belong to the baseline');
    });
  });
});
