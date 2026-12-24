// @doki/report: renders report data as a self-contained static HTML page. Pure, no Node APIs.

export { renderReport } from './html.ts';
// The suspect-task rule lives in @doki/schema so `doki regress` and the report agree; re-exported for existing users.
export { isSuspectTask, SUSPECT_CASE_PASS_RATE } from '@doki/schema';
export type { ReportOptions } from './html.ts';
export { paretoFront } from './pareto.ts';
export type { ParetoPoint } from './pareto.ts';
