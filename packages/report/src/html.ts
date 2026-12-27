import {
  describeSelection,
  formatTime,
  isSuspectTask,
  suspectTaskIds,
  SUSPECT_CASE_PASS_RATE,
  type Aggregate,
  type ConfigComparison,
  type FailureReason,
  type ReportData,
  type RunSelection,
  type RunSummary,
  type Scorecard,
  type TaskChange,
  type TaskScore,
} from '@doki/schema';
import { paretoFront, type ParetoPoint } from './pareto.ts';

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const percent = (rate: number | null) => (rate === null ? '–' : `${Math.round(rate * 100)}%`);
const dollars = (usd: number | undefined) =>
  usd === undefined ? '–' : usd === 0 ? '$0' : `$${usd < 0.1 ? usd.toFixed(4) : usd.toFixed(2)}`;

function duration(ms: number | undefined): string {
  if (ms === undefined) return '–';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

const STYLE = `
:root { color-scheme: light dark; --fg: #1f2328; --muted: #656d76; --line: #d0d7de; --bg: #ffffff; --accent: #0969da; --front: #1a7f37; --bad: #cf222e; --warn: #9a6700; }
@media (prefers-color-scheme: dark) { :root { --fg: #e6edf3; --muted: #8d96a0; --line: #30363d; --bg: #0d1117; --accent: #4493f8; --front: #3fb950; --bad: #f85149; --warn: #d29922; } }
body { font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); max-width: 1100px; margin: 2rem auto; padding: 0 1rem; }
h1 { font-size: 1.5rem; margin-bottom: 0; }
h2 { font-size: 1.2rem; margin-top: 2.5rem; border-bottom: 1px solid var(--line); padding-bottom: .3rem; }
h3 { font-size: 1rem; margin: 1.5rem 0 .5rem; }
.muted { color: var(--muted); }
table { border-collapse: collapse; }
th, td { border: 1px solid var(--line); padding: .4rem .7rem; text-align: left; vertical-align: top; }
td.cell { min-width: 8rem; }
.rate { font-size: 1.1rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.bar { height: 4px; background: var(--line); border-radius: 2px; margin: .2rem 0; }
.bar > span { display: block; height: 100%; border-radius: 2px; background: var(--accent); }
.detail { color: var(--muted); font-size: .85rem; font-variant-numeric: tabular-nums; }
.tag { font-size: .75rem; color: var(--muted); border: 1px solid var(--line); border-radius: 1rem; padding: 0 .4rem; margin-left: .3rem; }
.runs { list-style: none; margin: .3rem 0 0; padding: 0; font-size: .85rem; font-variant-numeric: tabular-nums; }
.pass { color: var(--front); font-weight: 600; }
.fail { color: var(--bad); font-weight: 600; }
.void { color: var(--muted); }
.near { color: var(--warn); }
.tag.suspect { color: var(--warn); border-color: var(--warn); }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
a { color: var(--accent); }
svg text { fill: var(--fg); font-size: 12px; }
svg .axis { stroke: var(--muted); }
svg .grid { stroke: var(--line); }
svg .point { fill: var(--accent); }
svg .point.front { fill: var(--front); }
svg .frontier { stroke: var(--front); fill: none; stroke-width: 2; stroke-dasharray: 5 4; }
`;

function cell(score: Aggregate | undefined): string {
  if (!score || score.scoredRuns === 0) return '<td class="cell detail">no scored runs</td>';
  const width = Math.round((score.passRate ?? 0) * 100);
  return [
    '<td class="cell">',
    `<div class="rate">${percent(score.passRate)}</div>`,
    `<div class="bar"><span style="width:${width}%"></span></div>`,
    `<div class="detail">${score.passedRuns}/${score.scoredRuns} runs · ${dollars(score.avgCostUsd)}/run · ${duration(score.avgDurationMs)}</div>`,
    ...(score.avgCasePassRate !== undefined
      ? [`<div class="detail" title="Average share of acceptance test cases passing">${percent(score.avgCasePassRate)} of test cases</div>`]
      : []),
    '</td>',
  ].join('');
}

function matrix(cards: readonly Scorecard[], baselineConfigId: string | undefined): string {
  const types = [...new Set(cards.flatMap((c) => c.byType.map((t) => t.type)))].sort();
  const head = cards
    .map((c) => `<th>${escapeHtml(c.configId)}${c.configId === baselineConfigId ? '<span class="tag">baseline</span>' : ''}</th>`)
    .join('');
  const rows = [
    `<tr><th>All tasks</th>${cards.map((c) => cell(c.overall)).join('')}</tr>`,
    ...types.map(
      (type) => `<tr><th>${escapeHtml(type)}</th>${cards.map((c) => cell(c.byType.find((t) => t.type === type)?.score)).join('')}</tr>`,
    ),
  ];
  return `<table><thead><tr><th>Task type</th>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function pointsChange(before: number | null, after: number | null): string {
  if (before === null || after === null) return '';
  const points = Math.round((after - before) * 100);
  return points === 0 ? 'no change' : `${points > 0 ? '+' : ''}${points} pts`;
}

function ratioChange(before: number | undefined, after: number | undefined): string {
  if (!before || after === undefined) return '';
  const change = Math.round((after / before - 1) * 100);
  return change === 0 ? 'no change' : `${change > 0 ? '+' : ''}${change}%`;
}

/** The selected runs next to the ones they are compared with, per config. */
function roundsSection(comparison: readonly ConfigComparison[], before: RunSelection, after: RunSelection, timeZone: string | undefined): string {
  const [old, now] = [escapeHtml(describeSelection(before, timeZone)), escapeHtml(describeSelection(after, timeZone))];
  const value = (from: string, to: string, change: string) =>
    `<td class="num">${from} → ${to}${change ? `<div class="detail">${change}</div>` : ''}</td>`;
  const rows = comparison.map((c) => {
    const { before: b, after: a } = c;
    const cells =
      c.comparedTasks === 0
        ? '<td class="detail" colspan="5">no task was scored on both sides</td>'
        : [
            `<td class="num">${c.comparedTasks}</td>`,
            value(`${percent(b.passRate)} (${b.passedRuns}/${b.scoredRuns})`, `${percent(a.passRate)} (${a.passedRuns}/${a.scoredRuns})`, pointsChange(b.passRate, a.passRate)),
            value(`${b.stableTasks}/${b.tasks}`, `${a.stableTasks}/${a.tasks}`, ''),
            value(dollars(b.avgCostUsd), dollars(a.avgCostUsd), ratioChange(b.avgCostUsd, a.avgCostUsd)),
            value(duration(b.avgDurationMs), duration(a.avgDurationMs), ratioChange(b.avgDurationMs, a.avgDurationMs)),
          ].join('');
    return `<tr><th>${escapeHtml(c.configId)}</th>${cells}</tr>`;
  });
  const list = (changes: readonly TaskChange[], text: (t: TaskChange) => string) => changes.map((t) => `${escapeHtml(t.taskId)} (${text(t)})`).join(', ');
  const notes = comparison.flatMap((c) => [
    `<li><strong>${escapeHtml(c.configId)}</strong>: pass rate changed on ${
      list(c.changedTasks, (t) => `${t.before.passedRuns}/${t.before.scoredRuns} → ${t.after.passedRuns}/${t.after.scoredRuns}`) || 'no task'
    }</li>`,
    ...(c.unevenTasks.length > 0
      ? [`<li class="near">! ${escapeHtml(c.configId)}: the two sides do not have the same number of scored runs on ${c.unevenTasks.length} task(s): ${list(c.unevenTasks, (t) => `${t.before.scoredRuns} → ${t.after.scoredRuns} runs`)}</li>`]
      : []),
    ...(c.configChanged ? [`<li class="near">! ${escapeHtml(c.configId)}: the config was edited in between, so differences may come from that</li>`] : []),
  ]);
  return [
    '<h3>Compared with other runs</h3>',
    `<p class="detail">Before: ${old}. After: ${now}. Only tasks scored on both sides count here. With few runs per task, small changes can be chance.</p>`,
    `<table><thead><tr><th>Config</th><th>Tasks</th><th>Pass rate</th><th>Stable tasks</th><th>Avg cost</th><th>Avg time</th></tr></thead><tbody>${rows.join('')}</tbody></table>`,
    `<ul>${notes.join('')}</ul>`,
  ].join('');
}

const W = 640;
const H = 360;
const M = { top: 20, right: 30, bottom: 45, left: 55 };

function scatter(cards: readonly Scorecard[]): string {
  const points: ParetoPoint[] = cards.flatMap((c) =>
    c.overall.avgCostUsd !== undefined && c.overall.passRate !== null
      ? [{ id: c.configId, cost: c.overall.avgCostUsd, passRate: c.overall.passRate }]
      : [],
  );
  const missing = cards.filter((c) => !points.some((p) => p.id === c.configId)).map((c) => escapeHtml(c.configId));
  const note = missing.length ? `<p class="detail">Not plotted (no cost or no scored runs): ${missing.join(', ')}</p>` : '';
  if (points.length === 0) return note;

  const maxCost = Math.max(...points.map((p) => p.cost)) * 1.15 || 1;
  const x = (cost: number) => M.left + (cost / maxCost) * (W - M.left - M.right);
  const y = (rate: number) => H - M.bottom - rate * (H - M.top - M.bottom);
  const front = paretoFront(points);
  const onFront = new Set(front.map((p) => p.id));
  const f = (n: number) => n.toFixed(1);

  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => `<line class="grid" x1="${M.left}" x2="${W - M.right}" y1="${f(y(r))}" y2="${f(y(r))}"/><text x="${M.left - 8}" y="${f(y(r) + 4)}" text-anchor="end">${percent(r)}</text>`)
    .join('');
  const ticks = [0, 0.5, 1]
    .map((t) => `<text x="${f(x(maxCost * t))}" y="${H - M.bottom + 18}" text-anchor="middle">${dollars(maxCost * t)}</text>`)
    .join('');
  const frontier = front.length > 1 ? `<polyline class="frontier" points="${front.map((p) => `${f(x(p.cost))},${f(y(p.passRate))}`).join(' ')}"/>` : '';
  const dots = points
    .map(
      (p) =>
        `<g><title>${escapeHtml(p.id)}: ${percent(p.passRate)}, ${dollars(p.cost)}/run</title><circle class="point${onFront.has(p.id) ? ' front' : ''}" cx="${f(x(p.cost))}" cy="${f(y(p.passRate))}" r="6"/><text x="${f(x(p.cost) + 9)}" y="${f(y(p.passRate) - 8)}">${escapeHtml(p.id)}</text></g>`,
    )
    .join('');
  return [
    `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Average cost per run against pass rate">`,
    grid,
    `<line class="axis" x1="${M.left}" x2="${W - M.right}" y1="${H - M.bottom}" y2="${H - M.bottom}"/>`,
    `<line class="axis" x1="${M.left}" x2="${M.left}" y1="${M.top}" y2="${H - M.bottom}"/>`,
    ticks,
    `<text x="${(W + M.left - M.right) / 2}" y="${H - 8}" text-anchor="middle">Average cost per run</text>`,
    `<text transform="rotate(-90)" x="${-(H - M.bottom + M.top) / 2}" y="14" text-anchor="middle">Pass rate</text>`,
    frontier,
    dots,
    '</svg>',
    `<p class="detail">Green points form the Pareto front: no other config is both cheaper and better. Front: ${front.map((p) => escapeHtml(p.id)).join(' → ')}</p>`,
    note,
  ].join('');
}

/** Warning codes the judge adds that change how a failure or pass should be read. */
const TESTS_PASSED_AFTER_TIMEOUT = 'tests-passed-after-timeout';
const STOPPED_WAITING = 'stopped-waiting';

const allRuns = (card: Scorecard) => card.tasks.flatMap((t) => t.results);
const scoredRuns = (card: Scorecard) => allRuns(card).filter((r) => r.outcome !== 'void');

const FAILURE_LABELS: Record<FailureReason, string> = {
  'tests-failed': 'Acceptance tests failed',
  timeout: 'Timed out',
  'agent-error': 'Agent error',
  'build-failed': 'Build failed',
  'existing-tests-broken': 'Existing tests broken',
  cheating: 'Cheating',
};

function failureTable(cards: readonly Scorecard[]): string {
  if (cards.every((c) => c.tasks.length === 0)) return '';
  const runs = cards.map(scoredRuns);
  const failed = runs.map((rs) => rs.filter((r) => r.outcome === 'failed'));
  if (failed.every((rs) => rs.length === 0)) return '<p class="detail">No failed runs.</p>';
  const reasons = (Object.keys(FAILURE_LABELS) as FailureReason[]).filter((reason) =>
    failed.some((rs) => rs.some((r) => r.failures.includes(reason))),
  );
  const row = (label: string, title: string, count: (rs: RunSummary[], i: number) => number) =>
    `<tr><th title="${escapeHtml(title)}">${escapeHtml(label)}</th>${runs.map((rs, i) => `<td class="num">${count(rs, i) || '–'}</td>`).join('')}</tr>`;
  const rows = [
    row('Failed runs', 'Scored runs that failed', (_, i) => failed[i]!.length),
    ...reasons.map((reason) =>
      row(`· ${FAILURE_LABELS[reason]}`, `Failed runs with "${reason}"; a run can fail for several reasons`, (_, i) =>
        failed[i]!.filter((r) => r.failures.includes(reason)).length,
      ),
    ),
    row('· Timed out, tests pass', 'Hit the time limit, yet the acceptance tests pass: done, but slowly or the host never exited', (_, i) =>
      failed[i]!.filter((r) => r.warnings.includes(TESTS_PASSED_AFTER_TIMEOUT)).length,
    ),
    row('Stopped after finishing', 'The agent had finished but its host kept waiting (e.g. for background jobs); doki stopped it', (rs) =>
      rs.filter((r) => r.warnings.includes(STOPPED_WAITING)).length,
    ),
    row('Not scored', 'Void runs: the reference fails here or doki could not carry out the run', (_, i) =>
      allRuns(cards[i]!).filter((r) => r.outcome === 'void').length,
    ),
  ];
  const head = cards.map((c) => `<th>${escapeHtml(c.configId)}</th>`).join('');
  return `<table><thead><tr><th>Runs</th>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function failureSection(cards: readonly Scorecard[]): string {
  const table = failureTable(cards);
  return table ? `<h3>Why runs failed</h3>${table}` : '';
}

/** Same rule as `doki regress`: a task regressed when the baseline passed it at least half the time and this config does not. */
function againstBaseline(cards: readonly Scorecard[], baselineConfigId: string | undefined): string {
  const base = cards.find((c) => c.configId === baselineConfigId);
  if (!base || cards.length < 2 || base.tasks.length === 0) return '';
  const baseRates = new Map(base.tasks.map((t) => [t.taskId, t.passRate]));
  const items = cards
    .filter((c) => c !== base)
    .map((card) => {
      const shifts = card.tasks.flatMap((t): { kind: 'regressed' | 'improved'; task: TaskScore; before: number }[] => {
        const before = baseRates.get(t.taskId);
        if (before === undefined || before === null || t.passRate === null) return [];
        if (before >= 0.5 && t.passRate < 0.5) return [{ kind: 'regressed' as const, task: t, before }];
        if (before < 0.5 && t.passRate >= 0.5) return [{ kind: 'improved' as const, task: t, before }];
        return [];
      });
      const list = (kind: 'regressed' | 'improved') => {
        const tasks = shifts.filter((s) => s.kind === kind);
        return tasks.length
          ? tasks.map((s) => `${escapeHtml(s.task.taskId)} (${percent(s.before)} → ${percent(s.task.passRate)})`).join(', ')
          : 'none';
      };
      return `<li><strong>${escapeHtml(card.configId)}</strong>: <span class="fail">regressed</span> ${list('regressed')}; <span class="pass">improved</span> ${list('improved')}</li>`;
    });
  return [
    '<h3>Against the baseline</h3>',
    `<p class="detail">Per task, compared with the latest runs of the baseline config ${escapeHtml(base.configId)}. A task regressed when the baseline passed it at least half the time and the other config does not; improved, the other way round.</p>`,
    `<ul>${items.join('')}</ul>`,
  ].join('');
}

/** Pass rate over the tasks not in `exclude`, from per-task counts; null without scored runs. */
function passRateWithout(card: Scorecard, exclude: ReadonlySet<string>): number | null {
  const kept = card.tasks.filter((t) => !exclude.has(t.taskId));
  const scored = kept.reduce((n, t) => n + t.scoredRuns, 0);
  return scored === 0 ? null : kept.reduce((n, t) => n + t.passedRuns, 0) / scored;
}

function suspectSection(cards: readonly Scorecard[]): string {
  const ids = suspectTaskIds(cards);
  if (ids.length === 0) return '';
  const exclude = new Set(ids);
  const head = cards.map((c) => `<th>${escapeHtml(c.configId)}</th>`).join('');
  const row = (label: string, rate: (card: Scorecard) => number | null) =>
    `<tr><th>${label}</th>${cards.map((c) => `<td class="num">${percent(rate(c))}</td>`).join('')}</tr>`;
  return [
    '<h3>Suspect tasks</h3>',
    `<p class="detail">Every config failed every run of these tasks, yet at least ${percent(SUSPECT_CASE_PASS_RATE)} of their test cases pass on average. Check whether the tests depend on implementation details (call counts, exact arguments) that a different correct solution would not match: ${ids.map(escapeHtml).join(', ')}.</p>`,
    `<table><thead><tr><th>Pass rate</th>${head}</tr></thead><tbody>`,
    row('All tasks', (c) => passRateWithout(c, new Set())),
    row('Without suspect tasks', (c) => passRateWithout(c, exclude)),
    '</tbody></table>',
  ].join('');
}

function runLabel(run: RunSummary): string {
  if (run.outcome === 'void') return '<span class="void">void</span>';
  if (run.outcome === 'passed') {
    const note = run.warnings.includes(STOPPED_WAITING) ? ' <span class="detail" title="The host kept waiting after the agent finished; doki stopped it">(stopped waiting)</span>' : '';
    return `<span class="pass">✓ passed</span>${note}`;
  }
  const reasons = run.failures.join(', ');
  if (run.warnings.includes(TESTS_PASSED_AFTER_TIMEOUT)) {
    return `<span class="fail">✗ ${escapeHtml(reasons)}</span> <span class="near" title="The acceptance tests pass">(tests pass)</span>`;
  }
  return `<span class="fail">✗ ${escapeHtml(reasons)}</span>`;
}

function runLine(run: RunSummary, runsHref: string | undefined): string {
  const figures = [
    duration(run.durationMs),
    ...(run.costUsd !== undefined ? [dollars(run.costUsd)] : []),
    ...(run.casePassRate !== undefined && run.outcome !== 'passed' ? [`${percent(run.casePassRate)} of cases`] : []),
  ].join(' · ');
  const href = (file: string | undefined) =>
    runsHref === undefined || file === undefined ? undefined : `${runsHref}/${encodeURIComponent(run.runId)}/${encodeURIComponent(file)}`;
  const links = (
    [
      ['diff', href(run.artifacts.diff)],
      ['agent', href(run.artifacts.trace)],
      ['tests', href(run.artifacts.testLog)],
    ] as const
  )
    .flatMap(([label, url]) => (url ? [`<a href="${escapeHtml(url)}">${label}</a>`] : []))
    .join(' ');
  return `<li title="${escapeHtml(run.runId)}">#${run.attempt} ${runLabel(run)} <span class="detail">${figures}</span>${links ? ` <span class="detail">${links}</span>` : ''}</li>`;
}

function taskTable(cards: readonly Scorecard[], runsHref: string | undefined): string {
  const ids: string[] = [];
  for (const card of cards) for (const t of card.tasks) if (!ids.includes(t.taskId)) ids.push(t.taskId);
  if (ids.length === 0) return '';
  const head = cards.map((c) => `<th>${escapeHtml(c.configId)}</th>`).join('');
  const rows = ids.map((id) => {
    const scores = cards.map((c) => c.tasks.find((t) => t.taskId === id));
    const info = scores.find((s) => s !== undefined)!;
    const suspect = isSuspectTask(scores)
      ? ` <span class="tag suspect" title="Every config failed every run, yet most test cases pass on average: check whether the tests depend on implementation details">suspect</span>`
      : '';
    const cells = scores.map((score) => {
      if (!score) return '<td class="cell detail">not run</td>';
      const summary = score.scoredRuns
        ? `<div><strong>${score.passedRuns}/${score.scoredRuns}</strong> passed${score.avgCasePassRate !== undefined ? ` <span class="detail">· ${percent(score.avgCasePassRate)} of cases</span>` : ''}</div>`
        : '<div class="detail">no scored runs</div>';
      return `<td class="cell">${summary}<ul class="runs">${score.results.map((r) => runLine(r, runsHref)).join('')}</ul></td>`;
    });
    return `<tr><th>${escapeHtml(id)}${suspect}<div class="detail">${escapeHtml(info.type)} · ${escapeHtml(info.difficulty)}</div></th>${cells.join('')}</tr>`;
  });
  return `<table><thead><tr><th>Task</th>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function tasksSection(cards: readonly Scorecard[], runsHref: string | undefined): string {
  const table = taskTable(cards, runsHref);
  if (!table) return '';
  const links = runsHref !== undefined ? ' Links open the diff, the agent output and the test log of a run.' : '';
  return `<h3>Tasks</h3><p class="detail">Every run of every task, per config.${links}</p>${table}`;
}

function section(entry: ReportData['suites'][number], data: ReportData, options: ReportOptions): string {
  const { name, version } = entry.suite;
  const cards = entry.scorecards;
  return [
    `<section><h2>${escapeHtml(name)}@v${version}</h2>`,
    `<p class="muted">${cards.length} config(s); pass rates count scored runs only.${entry.rounds ? ` Rounds: ${entry.rounds.map(escapeHtml).join(', ')}.` : ''}</p>`,
    entry.comparison && data.against ? roundsSection(entry.comparison, data.against, data.selection ?? {}, options.timeZone) : '',
    '<h3>Comparison matrix</h3>',
    matrix(cards, entry.baselineConfigId),
    '<h3>Cost and pass rate</h3>',
    scatter(cards),
    failureSection(cards),
    suspectSection(cards),
    againstBaseline(cards, entry.baselineConfigId),
    tasksSection(cards, options.runsHref),
    '</section>',
  ]
    .filter((part) => part !== '')
    .join('\n');
}

export interface ReportOptions {
  /** Where the run directories (`.doki/runs`) are, relative to the report file. Without it, runs are not linked. */
  runsHref?: string;
  /** IANA name of the time zone to show times in (default: the machine's). */
  timeZone?: string;
}

/** A self-contained HTML page (inline CSS and SVG, no scripts or network access), viewable offline. */
export function renderReport(data: ReportData, options: ReportOptions = {}): string {
  const body = data.suites.length
    ? data.suites.map((entry) => section(entry, data, options)).join('\n')
    : '<p>No runs yet. Run a suite with <code>doki run</code>, then generate the report again.</p>';
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Doki report</title>',
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    '<h1>Doki report</h1>',
    `<p class="muted">Generated ${escapeHtml(formatTime(data.generatedAt, options.timeZone))}${data.selection ? ` · Counts only ${escapeHtml(describeSelection(data.selection, options.timeZone))}` : ''}</p>`,
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
