export { aggregate, buildScorecard, byType, taskScores } from './scorecard.ts';
export type { Aggregate, RunResult, Scorecard, TaskScore } from './scorecard.ts';
export { compareRuns } from './compare.ts';
export type { ComparisonSide } from './compare.ts';
export { DEFAULT_REGRESS_RULES, compareWithBaseline } from './regress.ts';
export type { RegressCheck, RegressReport, RegressRule } from './regress.ts';
export { collectReport, regress, setBaseline } from './service.ts';
export type { BaselineOptions, BaselineResult, RegressOptions, ReportOptions } from './service.ts';
