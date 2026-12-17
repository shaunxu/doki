export { aggregate, buildScorecard, byType, taskScores } from './scorecard.ts';
export type { Aggregate, RunResult, Scorecard, TaskScore } from './scorecard.ts';
export { DEFAULT_REGRESS_RULES, compareWithBaseline } from './regress.ts';
export type { RegressCheck, RegressReport, RegressRule } from './regress.ts';
export { regress, setBaseline } from './service.ts';
export type { BaselineOptions, RegressOptions } from './service.ts';
