import { describe, expect, it } from 'vitest';
import type { Suite, Task } from '@doki/schema';
import { moduleOf, nextSuiteVersion, reviewDraft, taskId } from './draft.ts';

const task: Task = {
  id: 'trim-usernames-a1b2c3d',
  baseCommit: 'a1b2c3d',
  referenceCommit: 'b2c3d4e',
  prompt: 'Logging in with a username that has spaces returns 500. Fix it.',
  type: 'bugfix',
  difficulty: 'easy',
  testFiles: ['src/auth/login.test.ts'],
  testCommand: 'npm test',
};
const origin = { subject: 'fix: trim usernames', date: '2026-12-01T00:00:00Z', draftPrompt: 'Trim usernames.', changedFiles: ['src/auth/login.ts'] };

describe('draft helpers', () => {
  it('derives the module from the most-changed source file', () => {
    expect(
      moduleOf([
        { path: 'src/auth/login.ts', kind: 'source', added: 3, removed: 1 },
        { path: 'src/billing/invoice.ts', kind: 'source', added: 20, removed: 0 },
        { path: 'src/billing/invoice.test.ts', kind: 'test', added: 50, removed: 0 },
      ]),
    ).toBe('src/billing');
    expect(moduleOf([{ path: 'index.ts', kind: 'source', added: 1, removed: 0 }])).toBeUndefined();
    expect(moduleOf([])).toBeUndefined();
  });

  it('builds readable task ids', () => {
    expect(taskId('fix(auth): Trim usernames before lookup (#42)', 'a1b2c3d4e5')).toBe('trim-usernames-before-lookup-a1b2c3d');
    expect(taskId('!!!', 'a1b2c3d4e5')).toBe('a1b2c3d');
  });
});

describe('reviewDraft', () => {
  it('passes a valid draft and reports prompt warnings', () => {
    const leaky = { ...task, id: 'leaky', prompt: 'Change src/auth/login.ts to trim the username.' };
    const review = reviewDraft({ entries: [{ task, origin }, { task: leaky, origin }] });
    expect(review.ok).toBe(true);
    expect(review.tasks).toEqual([task, leaky]);
    expect(review.items.map((i) => [i.id, i.warnings.map((w) => w.code)])).toEqual([
      ['trim-usernames-a1b2c3d', []],
      ['leaky', ['mentions-file']],
    ]);
  });

  it('reports invalid tasks and duplicate ids with paths', () => {
    const review = reviewDraft({ entries: [{ task, origin }, { task: { ...task, type: 'chore' } }, { task, origin }] });
    expect(review.ok).toBe(false);
    expect(review.items[1]?.errors).toEqual([{ path: 'task.type', message: 'expected one of bugfix, feature, refactor, test, other' }]);
    expect(review.items[2]?.errors).toEqual([{ path: 'task.id', message: 'duplicate task id "trim-usernames-a1b2c3d"' }]);
  });

  it('rejects malformed and empty drafts', () => {
    expect(reviewDraft(null).ok).toBe(false);
    expect(reviewDraft({ entries: [] }).errors).toEqual([{ path: 'entries', message: 'must not be empty' }]);
  });
});

describe('nextSuiteVersion', () => {
  const v1: Suite = { name: 'bugfix', version: 1, createdAt: '2026-12-01T00:00:00Z', tasks: [task] };

  it('starts at version 1', () => {
    expect(nextSuiteVersion(undefined, 'bugfix', [task], 'now')).toEqual({
      suite: { name: 'bugfix', version: 1, createdAt: 'now', tasks: [task] },
      changed: true,
    });
  });

  it('keeps the existing version when nothing changed, whatever the key order', () => {
    expect(nextSuiteVersion(v1, 'bugfix', [task], 'later')).toEqual({ suite: v1, changed: false });
    const reordered = Object.fromEntries(Object.entries(task).reverse()) as unknown as Task;
    expect(nextSuiteVersion(v1, 'bugfix', [reordered], 'later').changed).toBe(false);
  });

  it('creates a new version on change and leaves the old one untouched', () => {
    const other = { ...task, id: 'other' };
    const { suite, changed } = nextSuiteVersion(v1, 'bugfix', [task, other], 'later');
    expect(changed).toBe(true);
    expect(suite.version).toBe(2);
    expect(v1.tasks).toEqual([task]);
  });
});
