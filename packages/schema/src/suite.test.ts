import { describe, expect, it } from 'vitest';
import { reviseSuite, suiteRef, validateSuite, type Suite, type Task } from './index.ts';

const task: Task = {
  id: 'fix-login-space',
  baseCommit: 'a1b2c3d',
  referenceCommit: 'e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3',
  prompt: 'Logging in with a username that has spaces returns 500. Fix it.',
  type: 'bugfix',
  difficulty: 'easy',
  module: 'auth',
  testFiles: ['src/auth/login.test.ts'],
  testCommand: 'pnpm vitest run src/auth/login.test.ts',
};

const suite: Suite = { name: 'bugfix', version: 1, createdAt: '2026-12-17T09:00:00Z', tasks: [task] };

describe('suite', () => {
  it('accepts a valid suite', () => {
    expect(validateSuite(suite).ok).toBe(true);
  });

  it('formats a stable reference', () => {
    expect(suiteRef(suite)).toBe('bugfix@v1');
  });

  it('revises into a new version without touching the original', () => {
    const other: Task = { ...task, id: 'add-logout' };
    const next = reviseSuite(suite, [task, other], '2026-12-18T09:00:00Z');
    expect(next).toEqual({ name: 'bugfix', version: 2, createdAt: '2026-12-18T09:00:00Z', tasks: [task, other] });
    expect(suite.version).toBe(1);
    expect(suite.tasks).toHaveLength(1);
    expect(validateSuite(next).ok).toBe(true);
  });

  it('rejects bad names, versions and empty task lists', () => {
    const result = validateSuite({ ...suite, name: 'Bug Fix', version: 0, tasks: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['name', 'version', 'tasks']);
  });

  it('reports invalid tasks with their index', () => {
    const result = validateSuite({ ...suite, tasks: [task, { ...task, id: 'b', prompt: '' }] });
    expect(result).toEqual({ ok: false, issues: [{ path: 'tasks[1].prompt', message: 'must not be empty' }] });
  });

  it('rejects duplicate task ids', () => {
    const result = validateSuite({ ...suite, tasks: [task, task] });
    expect(result).toEqual({ ok: false, issues: [{ path: 'tasks[1].id', message: 'duplicate task id "fix-login-space"' }] });
  });
});
