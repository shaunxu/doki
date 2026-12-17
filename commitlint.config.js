import conventional from '@commitlint/config-conventional';

/** Commit types, shared with the branch-name check (scripts/check-branch.js). */
export const TYPES = conventional.rules['type-enum'][2];

/** Optional scopes. Add one here when a new package or area appears. */
export const SCOPES = ['repo', 'deps', 'schema', 'core', 'testkit', 'adapters', 'report', 'cli'];

export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [2, 'always', SCOPES],
  },
};
