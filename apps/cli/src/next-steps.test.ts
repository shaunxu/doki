import { describe, expect, it } from 'vitest';
import type { ReportData } from '@doki/schema';
import { nextSteps, type Progress } from './next-steps.ts';

const scorecard = (configId: string) => ({ configId }) as ReportData['suites'][number]['scorecards'][number];
const base: Progress = {
  repo: { path: '/r', isGitRepo: true, head: 'abc' },
  agents: [
    { id: 'claude-code', displayName: 'Claude Code', installed: true },
    { id: 'opencode', displayName: 'OpenCode', installed: false },
  ],
  sandboxes: [{ kind: 'box', autoOn: ['linux'], check: { available: true } }],
  platform: 'linux',
  config: { found: true },
  suites: [{ name: 'bugfix', version: 2, taskCount: 10 }],
  report: { generatedAt: '', suites: [] },
};
const at = (patch: Partial<Progress>) => nextSteps({ ...base, ...patch });

describe('nextSteps', () => {
  it('asks for a git repository with history first', () => {
    expect(at({ repo: { path: '/r', isGitRepo: false } })).toEqual([expect.stringMatching(/inside the git repository/)]);
    expect(at({ repo: { path: '/r', isGitRepo: true } })).toEqual([expect.stringMatching(/commit some history/)]);
  });

  it('lists what this machine lacks before the next workflow step', () => {
    const steps = at({
      agents: base.agents.map((a) => ({ ...a, installed: false })),
      sandboxes: [{ kind: 'box', autoOn: ['linux'], check: { available: false, reason: 'not installed', hint: 'apt install box' } }],
      config: { found: false },
    });
    expect(steps).toEqual([
      'install and log in to an agent host: Claude Code or OpenCode',
      'make a sandbox work (apt install box), or run agents with --sandbox none',
      expect.stringMatching(/^doki init/),
    ]);
  });

  it('does not ask for a sandbox where none exists for the platform', () => {
    expect(at({ platform: 'win32', config: { found: false } })).toEqual([expect.stringMatching(/^doki init/)]);
  });

  it('walks through the workflow: init, mine, run, baseline, compare', () => {
    expect(at({ config: { found: true, error: 'bad testCommand' } })).toEqual(['fix doki.config: bad testCommand']);
    expect(at({ ledgerError: 'v1.json: tasks must be an array' })).toEqual(['fix the ledger in .doki/: v1.json: tasks must be an array']);
    expect(at({ config: { found: false } })[0]).toMatch(/^doki init/);
    expect(at({ suites: [] })[0]).toMatch(/^doki mine/);
    expect(at({})[0]).toMatch(/^doki run --suite bugfix --config <id>/);
    const tested = { suite: { name: 'bugfix', version: 2 }, scorecards: [scorecard('fast')] };
    expect(at({ report: { generatedAt: '', suites: [tested] } })[0]).toMatch(/^doki baseline set --suite bugfix@v2 --config fast/);
    const based = { ...tested, baselineConfigId: 'fast' };
    expect(at({ report: { generatedAt: '', suites: [based] } })[0]).toMatch(/regress .* report --open$/);
  });
});
