// @doki/schema — shared types and validators.
// Must stay free of Node APIs: it is imported by browser code (web / h5) too.

export const SCHEMA_VERSION = 1;

export type { ValidationIssue, ValidationResult } from './validate.ts';
export * from './task.ts';
export * from './suite.ts';
export * from './agent.ts';
export * from './run.ts';
export * from './verdict.ts';
export * from './project.ts';
export * from './baseline.ts';
export * from './scorecard.ts';
export * from './time.ts';
