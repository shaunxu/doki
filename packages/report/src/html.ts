import type { Aggregate, ReportData, Scorecard } from '@doki/schema';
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
:root { color-scheme: light dark; --fg: #1f2328; --muted: #656d76; --line: #d0d7de; --bg: #ffffff; --accent: #0969da; --front: #1a7f37; }
@media (prefers-color-scheme: dark) { :root { --fg: #e6edf3; --muted: #8d96a0; --line: #30363d; --bg: #0d1117; --accent: #4493f8; --front: #3fb950; } }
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

function section(entry: ReportData['suites'][number]): string {
  const { name, version } = entry.suite;
  const cards = entry.scorecards;
  return [
    `<section><h2>${escapeHtml(name)}@v${version}</h2>`,
    `<p class="muted">${cards.length} config(s); pass rates count scored runs only.</p>`,
    '<h3>Comparison matrix</h3>',
    matrix(cards, entry.baselineConfigId),
    '<h3>Cost and pass rate</h3>',
    scatter(cards),
    '</section>',
  ].join('\n');
}

/** A self-contained HTML page (inline CSS and SVG, no scripts or network access), viewable offline. */
export function renderReport(data: ReportData): string {
  const body = data.suites.length
    ? data.suites.map(section).join('\n')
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
    `<p class="muted">Generated ${escapeHtml(data.generatedAt)}</p>`,
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
