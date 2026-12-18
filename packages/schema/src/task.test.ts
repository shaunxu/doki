import { describe, expect, it } from 'vitest';
import { DIFFICULTIES, SCHEMA_VERSION, TASK_TYPES, isDifficulty, isTaskType, validateTask, type Task } from './index.ts';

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

describe('task', () => {
  it('exposes a schema version', () => {
    expect(SCHEMA_VERSION).toBe(1);
  });

  it('recognises task types and difficulties', () => {
    for (const type of TASK_TYPES) expect(isTaskType(type)).toBe(true);
    for (const level of DIFFICULTIES) expect(isDifficulty(level)).toBe(true);
    expect(isTaskType('unknown')).toBe(false);
    expect(isTaskType(42)).toBe(false);
    expect(isDifficulty('extreme')).toBe(false);
  });

  it('accepts a valid task', () => {
    expect(validateTask(task)).toEqual({ ok: true, value: task });
    const { module: _module, ...minimal } = task;
    expect(validateTask({ ...minimal, repo: 'git@example.com:acme/app.git' }).ok).toBe(true);
  });

  it('rejects bad commits, enums and empty test lists', () => {
    const result = validateTask({ ...task, baseCommit: 'HEAD~1', type: 'chore', difficulty: 'x', testFiles: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((i) => i.path)).toEqual(['baseCommit', 'type', 'difficulty', 'testFiles']);
    }
  });

  it('accepts an interface and rejects malformed ones', () => {
    const iface = [{ path: 'src/a.ts', newFile: true, declarations: ['export function a(): void'] }];
    expect(validateTask({ ...task, interface: iface }).ok).toBe(true);
    const result = validateTask({ ...task, interface: [{ path: '', declarations: [] }, { path: 'b.ts', newFile: 'yes', declarations: ['x'] }] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((i) => i.path)).toEqual(['interface[0].path', 'interface[0].declarations', 'interface[1].newFile']);
    }
  });

  it('accepts test data files', () => {
    expect(validateTask({ ...task, supportFiles: ['src/auth/fixtures/users.json'] }).ok).toBe(true);
    expect(validateTask({ ...task, supportFiles: [''] }).ok).toBe(false);
  });

  it('requires the reference commit to differ from the base', () => {
    const result = validateTask({ ...task, referenceCommit: task.baseCommit });
    expect(result).toEqual({ ok: false, issues: [{ path: 'referenceCommit', message: 'must differ from baseCommit' }] });
  });
});
