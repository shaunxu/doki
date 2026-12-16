import { describe, expect, it } from 'vitest';
import { checkBranchName, checkPushedRefs } from './check-branch.js';

const sha = 'a'.repeat(40);
const push = (branch) => `refs/heads/x ${sha} refs/heads/${branch} ${sha}\n`;

describe('checkBranchName', () => {
  it.each(['feat/mine-command', 'fix/verify-timeout', 'chore/commitlint', 'docs/adr-0001', 'build/node-24.1'])('accepts %s', (name) => {
    expect(checkBranchName(name)).toBeUndefined();
  });

  it.each(['my-branch', 'feature/x', 'feat/', 'feat/Upper', 'feat/two__underscores', 'feat/a/b'])('rejects %s', (name) => {
    expect(checkBranchName(name)).toMatch(/Invalid branch name/);
  });

  it('allows main and bot branches', () => {
    expect(checkBranchName('main')).toBeUndefined();
    expect(checkBranchName('dependabot/npm_and_yarn/vitest-5.2.0')).toBeUndefined();
  });
});

describe('checkPushedRefs', () => {
  it('blocks direct pushes to main', () => {
    expect(checkPushedRefs(push('main'))).toEqual([expect.stringMatching(/Direct pushes to "main"/)]);
  });

  it('checks the pushed branch name', () => {
    expect(checkPushedRefs(push('feat/ok'))).toEqual([]);
    expect(checkPushedRefs(push('wip'))).toHaveLength(1);
  });

  it('ignores tags', () => {
    expect(checkPushedRefs(`refs/tags/v1 ${sha} refs/tags/v1 ${sha}\n`)).toEqual([]);
  });
});
