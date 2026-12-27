import type { Aggregate, RegressReport, RunEstimate, Scorecard } from '@doki/core';
import { describeSelection } from '@doki/schema';

export const percent = (rate: number | null) => (rate === null ? '-' : `${Math.round(rate * 100)}%`);
export const dollars = (usd: number | undefined) => (usd === undefined ? '-' : `$${usd < 0.1 ? usd.toFixed(4) : usd.toFixed(2)}`);

export function duration(ms: number | undefined): string {
  if (ms === undefined) return '-';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/** For estimates: no seconds, e.g. `2h35m`. */
export function roughDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

export function formatEstimate(estimate: RunEstimate): string[] {
  const { tasks, repeat, runs, costUsd, durationMs, basis, tasksWithoutHistory } = estimate;
  const plan = `${estimate.suite} with ${estimate.configId}: ${tasks} task(s) × ${repeat} = ${runs} runs`;
  if (durationMs === undefined) {
    return [
      `Estimate for ${plan}, cost and time unknown`,
      '  No earlier runs of these tasks. To find out cheaply, run one first: --task <id> --repeat 1',
    ];
  }
  const sources = [
    ...(basis['same-config'] > 0 ? [`${basis['same-config']} with this config`] : []),
    ...(basis['same-host'] > 0 ? [`${basis['same-host']} with other configs of the same host`] : []),
    ...(basis['other-host'] > 0 ? [`${basis['other-host']} with other hosts`] : []),
  ];
  return [
    `Estimate for ${plan}, ${costUsd !== undefined ? `about ${dollars(costUsd)}` : 'cost unknown (not reported by earlier runs)'}, about ${roughDuration(durationMs)}`,
    `  Based on earlier runs of these tasks: ${sources.join(', ')}`,
    ...(basis['same-host'] + basis['other-host'] > 0 ? ['  ! Other configs can cost and take much more or less than this one'] : []),
    ...(tasksWithoutHistory > 0 ? [`  ! ${tasksWithoutHistory} task(s) never ran before and are assumed to be average`] : []),
  ];
}

const rule = '─'.repeat(60);
const rate = (value: number | undefined) => (value === undefined ? '-' : percent(value));
const row = (label: string, value: string) => `${label.padEnd(14)}${value}`;

function aggregateLines(a: Aggregate): string[] {
  return [
    row('Pass rate', `${percent(a.passRate)}  (${a.passedRuns}/${a.scoredRuns} scored runs${a.runs > a.scoredRuns ? `, ${a.runs - a.scoredRuns} void` : ''})`),
    row('Stable tasks', `${a.stableTasks}/${a.tasks}  (passed every time)`),
    row('Test cases', a.avgCasePassRate === undefined ? '-' : `${percent(a.avgCasePassRate)}  (avg share of acceptance test cases passing)`),
    row('Warnings', String(a.warnings)),
    row('Avg cost', `${dollars(a.avgCostUsd)}/run`),
    row('Avg time', duration(a.avgDurationMs)),
  ];
}

export function formatScorecard(card: Scorecard): string[] {
  return [
    `Config: ${card.configId}    Suite: ${card.suite.name}@v${card.suite.version}`,
    rule,
    ...aggregateLines(card.overall),
    ...(card.byType.length > 1
      ? ['', 'By task type:', ...card.byType.map(({ type, score }) => `  ${type.padEnd(10)} ${percent(score.passRate).padStart(4)}  ${dollars(score.avgCostUsd)}/run  ${duration(score.avgDurationMs)}`)]
      : []),
    rule,
  ];
}

function change(candidate: number | undefined | null, baseline: number | undefined | null, kind: 'points' | 'ratio'): string {
  if (candidate === undefined || candidate === null || baseline === undefined || baseline === null) return '';
  if (kind === 'points') {
    const d = Math.round((candidate - baseline) * 100);
    return d === 0 ? 'no change' : `${d > 0 ? '+' : ''}${d} pts`;
  }
  if (baseline === 0) return '';
  const d = Math.round((candidate / baseline - 1) * 100);
  return d === 0 ? 'no change' : `${d > 0 ? '+' : ''}${d}%`;
}

export function formatReport(report: RegressReport): string[] {
  const { baseline: b, candidate: c } = report.overall;
  const vs = (value: string, base: string, delta: string) => `${value}  (baseline ${base}${delta ? `, ${delta}` : ''})`;
  const lines = [
    `Config: ${report.candidate.configId}    Suite: ${report.baseline.suite.name}@v${report.baseline.suite.version}    Baseline: ${report.baseline.configId}`,
    ...(report.selection
      ? [`Counted: ${describeSelection(report.selection)}, ${report.candidate.overall.runs} run(s)${report.excludedRuns ? `; left out ${report.excludedRuns} that belong to the baseline` : ''}`]
      : []),
    `Compared on ${report.comparedTasks.length} task(s) scored on both sides`,
    rule,
    row('Pass rate', vs(percent(c.passRate), percent(b.passRate), change(c.passRate, b.passRate, 'points'))),
    row('Stable tasks', vs(`${c.stableTasks}/${c.tasks}`, `${b.stableTasks}/${b.tasks}`, '')),
    row('Test cases', vs(rate(c.avgCasePassRate), rate(b.avgCasePassRate), change(c.avgCasePassRate, b.avgCasePassRate, 'points'))),
    row('Warnings', vs(String(c.warnings), String(b.warnings), '')),
    row('Avg cost', vs(`${dollars(c.avgCostUsd)}/run`, dollars(b.avgCostUsd), change(c.avgCostUsd, b.avgCostUsd, 'ratio'))),
    row('Avg time', vs(duration(c.avgDurationMs), duration(b.avgDurationMs), change(c.avgDurationMs, b.avgDurationMs, 'ratio'))),
    row('Regressed', report.regressedTasks.join(', ') || '-'),
    row('Improved', report.improvedTasks.join(', ') || '-'),
    row('Suspect', report.suspectTasks.join(', ') || '-'),
  ];
  if (report.withoutSuspect) {
    const { baseline: wb, candidate: wc } = report.withoutSuspect;
    lines.push(
      row('Without them', vs(percent(wc.passRate), percent(wb.passRate), change(wc.passRate, wb.passRate, 'points'))),
      `  Suspect: both configs failed every run, yet most test cases pass. Check whether the tests depend on implementation details.`,
    );
  }
  if (report.byType.length > 1) {
    lines.push('', 'By task type (pass rate, avg cost):');
    for (const t of report.byType) {
      lines.push(
        `  ${t.type.padEnd(10)} ${percent(t.candidate.passRate).padStart(4)} vs ${percent(t.baseline.passRate).padStart(4)}   ${dollars(t.candidate.avgCostUsd)} vs ${dollars(t.baseline.avgCostUsd)}`,
      );
    }
  }
  lines.push(rule);
  for (const check of report.checks) lines.push(`${check.ok ? '✓' : '✗'} ${check.detail}`);
  lines.push(`Result: ${report.passed ? 'PASS' : 'FAIL'}`);
  return lines;
}
