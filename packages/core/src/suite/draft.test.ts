import { describe, expect, it } from 'vitest';
import type { Suite, Task } from '@doki/schema';
import { entryFromCandidate, moduleOf, nextSuiteVersion, reviewDraft, taskId, type VerifiedCandidate } from './draft.ts';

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
    // Subjects without ASCII words are named after the module they change.
    expect(taskId('feat(mobile): 工作台长按预览', 'a649d66ffff', 'mobile/src/features/work/home')).toBe('mobile-work-home-a649d66');
    expect(taskId('修复登录', 'a1b2c3d4e5', 'src')).toBe('a1b2c3d');
    expect(taskId('fix: trim names', 'a1b2c3d4e5', 'src/auth')).toBe('trim-names-a1b2c3d');
  });

  it('leaves ticket numbers out of task ids', () => {
    const mod = 'packages/views/src/work/workflows/runs';
    // Ticket + English: the ticket goes, the words stay.
    expect(taskId('fix(views): #RP-564 close stale run log dialog (#1926)', '6711608aaa', mod)).toBe('close-stale-run-log-dialog-6711608');
    expect(taskId('feat: #RP-313 workflow-template-preview-dialog (#1777)', 'a85d1c8aaa')).toBe('workflow-template-preview-dialog-a85d1c8');
    expect(taskId('[ABC-12] Fix login redirect', 'a1b2c3d4e5')).toBe('fix-login-redirect-a1b2c3d');
    expect(taskId('REP-7: add retries', 'a1b2c3d4e5')).toBe('add-retries-a1b2c3d');
    // Ticket + Chinese: stray English words do not name the task, the module does.
    expect(taskId('fix(views): #RP-478 运行历史悬停改默认箭头 (#1813)', '2a250f7aaa', mod)).toBe('views-work-workflows-runs-2a250f7');
    expect(taskId('fix(views): #RP-482 IM 连接选择器搜索框补「搜索 IM 连接」占位 (#1822)', 'a900d48aaa', 'packages/views/src/space/im'))
      .toBe('views-space-im-a900d48');
    expect(taskId('feat: #RP-476 移动端任务列表与看板展示正在运行的 Agent (#1812)', 'd7f4af1aaa', 'packages/views/src/work/mobile'))
      .toBe('views-work-mobile-d7f4af1');
    // Only Chinese, and only a ticket.
    expect(taskId('统一对话模块中文术语', '20c4df9aaa', 'packages/core/src/locales/zh-CN')).toBe('core-locales-zh-cn-20c4df9');
    expect(taskId('#RP-9 (#12)', 'a1b2c3d4e5', 'src')).toBe('a1b2c3d');
    // Words with digits and hyphens that are not ticket references stay.
    expect(taskId('fix: support utf-8 in csv export', 'a1b2c3d4e5')).toBe('support-utf-8-in-csv-export-a1b2c3d');
  });
});

describe('entryFromCandidate', () => {
  const candidate = {
    commit: 'b2c3d4e5f6',
    parent: 'a1b2c3d4e5',
    subject: 'fix(list): keep list data on refresh',
    body: 'Lists flash a skeleton on every realtime event.\nSwitch back to invalidateQueries with refetchType active.\nAdd keepPreviousRows for the board.',
    date: '2026-12-19T00:00:00Z',
    type: 'bugfix',
    difficulty: 'medium',
    files: [{ path: 'src/list/refresh.ts', kind: 'source', added: 10, removed: 2 }],
    verification: { commit: 'b2c3d4e5f6', parent: 'a1b2c3d4e5', testFiles: ['src/list/refresh.test.ts'], testCommand: 'npm test', accepted: true },
  } as unknown as VerifiedCandidate;

  it('drops lines naming any code the change writes, but records only new names', () => {
    const entry = entryFromCandidate(candidate, [], { added: ['keepPreviousRows'], used: ['invalidateQueries', 'keepPreviousRows'] });
    expect(entry.task.prompt).toBe('Keep list data on refresh.\n\nLists flash a skeleton on every realtime event.');
    expect(entry.origin?.addedIdentifiers).toEqual(['keepPreviousRows']);
  });

  it('keeps the body when no identifiers are known', () => {
    const entry = entryFromCandidate(candidate);
    expect(entry.task.prompt).toContain('invalidateQueries');
    expect(entry.origin?.addedIdentifiers).toBeUndefined();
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

  it('flags identifiers from the reference change and allows interface files', () => {
    const named = { ...task, prompt: 'Usernames with spaces fail. Call normalizeUsername before the lookup.' };
    const withIds = { ...origin, addedIdentifiers: ['normalizeUsername'] };
    expect(reviewDraft({ entries: [{ task: named, origin: withIds }] }).items[0]?.warnings.map((w) => w.code)).toEqual(['mentions-identifier']);
    // Drafts written before identifiers were recorded are still reviewed.
    expect(reviewDraft({ entries: [{ task: named, origin }] }).items[0]?.warnings).toEqual([]);

    const newFile = {
      ...task,
      prompt: 'Usernames with spaces fail. Add the helpers in src/auth/normalize.ts.',
      interface: [{ path: 'src/auth/normalize.ts', newFile: true, declarations: ['export function normalizeUsername(name: string): string'] }],
    };
    const changed = { ...withIds, changedFiles: ['src/auth/login.ts', 'src/auth/normalize.ts'] };
    expect(reviewDraft({ entries: [{ task: newFile, origin: changed }] }).items[0]?.warnings).toEqual([]);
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
