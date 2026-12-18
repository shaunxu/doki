import { describe, expect, it } from 'vitest';
import type { Aggregate, ReportData, Scorecard } from '@doki/schema';
import { renderReport } from './html.ts';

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
