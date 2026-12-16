// @doki/schema — shared types and validators.
// Must stay free of Node APIs: it is imported by browser code (web / h5) too.

export const SCHEMA_VERSION = 1;

export * from './task.ts';
export type * from './agent.ts';
