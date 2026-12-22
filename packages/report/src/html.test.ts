import { describe, expect, it } from 'vitest';
import type { Aggregate, ReportData, Scorecard } from '@doki/schema';
import type { RunSummary, TaskScore } from '@doki/schema';
import { isSuspectTask, renderReport } from './html.ts';

const agg = (passRate: number | null, avgCostUsd?: number, avgDurationMs = 90_000): Aggregate => ({
  tasks: 4,
  runs: 12,
  scoredRuns: 12,
  passedRuns: Math.round((passRate ?? 0) * 12),
  passRate,
  stableTasks: 2,
  ...(avgCostUsd !== undefined ? { avgCostUsd } : {}),
  avgDurationMs,
  warnings: 0,
});

const card = (configId: string, overall: Aggregate, bugfix: Aggregate, feature?: Aggregate): Scorecard => ({
  suite: { name: 'bugfix', version: 2 },
  configId,
  configHash: 'a'.repeat(64),
  overall,
  byType: [{ type: 'bugfix', score: bugfix }, ...(feature ? [{ type: 'feature' as const, score: feature }] : [])],
  tasks: [],
});

const data: ReportData = {
  generatedAt: '2026-12-17T10:00:00.000Z',
  suites: [
    {
      suite: { name: 'bugfix', version: 2 },
      baselineConfigId: 'cc-sonnet',
      scorecards: [
        card('cc-sonnet', agg(0.85, 0.65, 250_000), agg(0.9, 0.5), agg(0.8, 0.8)),
        card('oc-model-b', agg(0.78, 0.21, 160_000), agg(0.9, 0.15), agg(0.66, 0.27)),
        card('cc-opus', agg(0.8, 1.2), agg(0.85, 1.1)),
        card('<no-cost>', agg(0.5), agg(0.5)),
      ],
    },
  ],
};

describe('renderReport', () => {
  it('renders the matrix and the cost/pass-rate scatter as one static page', () => {
    expect(renderReport(data)).toMatchSnapshot();
  });

  it('is self-contained and escapes user-provided text', () => {
    const html = renderReport(data);
    expect(html).not.toMatch(/<script|<link|https?:\/\//);
    expect(html).toContain('&lt;no-cost&gt;');
    expect(html).not.toContain('<no-cost>');
    expect(html).toContain('Not plotted (no cost or no scored runs): &lt;no-cost&gt;');
    expect(html).toContain('Front: oc-model-b → cc-sonnet');
  });

  it('shows the test case pass rate when known', () => {
    const counted: ReportData = { ...data, suites: [{ ...data.suites[0]!, scorecards: [card('x', { ...agg(0.5), avgCasePassRate: 0.83 }, agg(0.5))] }] };
    expect(renderReport(counted)).toContain('83% of test cases');
    expect(renderReport(data)).not.toContain('of test cases');
  });

  it('explains an empty report', () => {
    expect(renderReport({ generatedAt: 'now', suites: [] })).toContain('No runs yet.');
  });
});

const runOf = (attempt: number, outcome: RunSummary['outcome'], extra: Partial<RunSummary> = {}): RunSummary => ({
  runId: `r-${attempt}-${outcome}`,
  attempt,
  outcome,
  failures: outcome === 'failed' ? ['tests-failed'] : [],
  warnings: [],
  durationMs: 60_000,
  costUsd: 0.02,
  artifacts: { diff: 'diff.patch', trace: 'agent-output.log', testLog: 'test.log' },
  ...extra,
});

const scoreOf = (taskId: string, results: RunSummary[], avgCasePassRate?: number): TaskScore => {
  const scored = results.filter((r) => r.outcome !== 'void');
  const passed = scored.filter((r) => r.outcome === 'passed').length;
  return {
    taskId,
    type: 'bugfix',
    difficulty: 'easy',
    runs: results.length,
    scoredRuns: scored.length,
    passedRuns: passed,
    passRate: scored.length ? passed / scored.length : null,
    ...(avgCasePassRate !== undefined ? { avgCasePassRate } : {}),
    results,
  };
};

const timeoutPass = { failures: ['timeout' as const], warnings: ['tests-passed-after-timeout'], casePassRate: 1 };
const perTask: ReportData = {
  generatedAt: '2026-12-22T00:00:00.000Z',
  suites: [
    {
      suite: { name: 'web', version: 1 },
      baselineConfigId: 'base',
      scorecards: [
        {
          ...card('base', agg(0.5), agg(0.5)),
          tasks: [
            scoreOf('kept', [runOf(1, 'passed'), runOf(2, 'passed')]),
            scoreOf('lost', [runOf(1, 'passed'), runOf(2, 'failed', timeoutPass)]),
            scoreOf('picky', [runOf(1, 'failed', { casePassRate: 0.9 }), runOf(2, 'failed', { casePassRate: 0.8 })], 0.85),
            scoreOf('<b>', [runOf(1, 'void', { failures: [] })]),
          ],
        },
        {
          ...card('other', agg(0.5), agg(0.5)),
          tasks: [
            scoreOf('kept', [runOf(1, 'passed', { warnings: ['stopped-waiting'] }), runOf(2, 'passed')]),
            scoreOf('lost', [runOf(1, 'failed', timeoutPass), runOf(2, 'failed', { failures: ['timeout', 'tests-failed'] })]),
            scoreOf('picky', [runOf(1, 'failed', { casePassRate: 0.9 })], 0.9),
          ],
        },
      ],
    },
  ],
};

describe('renderReport: per-task results', () => {
  const html = renderReport(perTask, { runsHref: '../.doki/runs' });

  it('shows every run of every task per config, linked to its artifacts', () => {
    expect(html).toContain('<h3>Tasks</h3>');
    expect(html).toContain('<strong>1/2</strong> passed');
    expect(html).toContain('href="../.doki/runs/r-1-passed/diff.patch"');
    expect(html).toContain('href="../.doki/runs/r-2-failed/agent-output.log"');
    expect(html).toContain('href="../.doki/runs/r-2-failed/test.log"');
    expect(html).toContain('not run');
    expect(html).toContain('&lt;b&gt;');
    expect(html).not.toContain('<b>');
  });

  it('tells a timeout whose tests pass from other failures', () => {
    expect(html).toContain('<span class="fail">✗ timeout</span> <span class="near" title="The acceptance tests pass">(tests pass)</span>');
    expect(html).toContain('<span class="fail">✗ timeout, tests-failed</span> <span class="detail">');
    expect(html).toContain('(stopped waiting)');
    expect(html).toContain('90% of cases');
  });

  it('counts why runs failed per config', () => {
    const row = (label: string) =>
      [...(new RegExp(`<th[^>]*>${label}</th>((?:<td class="num">[^<]*</td>)+)</tr>`).exec(html)?.[1] ?? '').matchAll(/<td class="num">([^<]*)<\/td>/g)].map((m) => m[1]);
    expect(row('Failed runs')).toEqual(['3', '3']);
    expect(row('· Acceptance tests failed')).toEqual(['2', '2']);
    expect(row('· Timed out')).toEqual(['1', '2']);
    expect(row('· Timed out, tests pass')).toEqual(['1', '1']);
    expect(row('Stopped after finishing')).toEqual(['–', '1']);
    expect(row('Not scored')).toEqual(['1', '–']);
  });

  it('lists tasks that regressed or improved against the baseline', () => {
    expect(html).toContain('<strong>other</strong>: <span class="fail">regressed</span> lost (50% → 0%); <span class="pass">improved</span> none');
  });

  it('flags a task every config fails though most cases pass', () => {
    expect(html).toMatch(/picky <span class="tag suspect"/);
    expect(html).not.toMatch(/lost <span class="tag suspect"/);
  });

  it('leaves runs unlinked without a runs location', () => {
    expect(renderReport(perTask)).not.toContain('href=');
  });
});

describe('isSuspectTask', () => {
  const failing = (rate?: number) => scoreOf('t', [runOf(1, 'failed')], rate);

  it('needs every config to fail every scored run with a high average case pass rate', () => {
    expect(isSuspectTask([failing(0.9), failing(0.7)])).toBe(true);
    expect(isSuspectTask([failing(0.9), failing(0.6)])).toBe(false);
    expect(isSuspectTask([failing(0.9), scoreOf('t', [runOf(1, 'passed')], 1)])).toBe(false);
    expect(isSuspectTask([failing(0.9), undefined])).toBe(true);
  });

  it('needs counted test cases and scored runs', () => {
    expect(isSuspectTask([failing()])).toBe(false);
    expect(isSuspectTask([scoreOf('t', [runOf(1, 'void')])])).toBe(false);
    expect(isSuspectTask([])).toBe(false);
  });
});
