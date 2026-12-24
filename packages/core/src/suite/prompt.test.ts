import { describe, expect, it } from 'vitest';
import { checkPrompt, draftPrompt, taskPrompt } from './prompt.ts';

describe('draftPrompt', () => {
  it('cleans up the commit message', () => {
    expect(draftPrompt('fix(auth): trim usernames before lookup (#42)', '')).toBe('Trim usernames before lookup.');
    expect(
      draftPrompt('feat: add CSV export', 'Users need to export reports.\n\nSigned-off-by: A <a@b.c>\nCo-Authored-By: B <b@c.d>'),
    ).toBe('Add CSV export.\n\nUsers need to export reports.');
  });

  it('keeps only the motivation of a PR-style body, never the implementation', () => {
    const body = [
      'Reports are slow for large accounts.',
      '',
      '## Background',
      '',
      'Customers with 10k invoices wait a minute for the monthly report.',
      'The slow part is in report/build.ts.',
      '',
      '## Changes',
      '',
      '- cache invoice totals in `totals.ts`',
      '- add an index on invoices.account_id',
      '',
      '```ts',
      'export function cachedTotal() {}',
      '```',
      '',
      '## Testing',
      '',
      '- [x] pnpm test',
      '',
      'Refs #12',
      '',
      '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    ].join('\n');
    expect(draftPrompt('perf(report): speed up monthly reports (#40)', body, ['src/report/build.ts', 'src/report/totals.ts'])).toBe(
      'Speed up monthly reports.\n\nReports are slow for large accounts.\n\nCustomers with 10k invoices wait a minute for the monthly report.',
    );
  });

  it('drops code blocks, checklists and issue links outside sections too', () => {
    const body = ['Closes #3', '- [ ] tested', '```', 'secret()', '```', 'Exports time out after 30 seconds.'].join('\n');
    expect(draftPrompt('fix: export timeout', body)).toBe('Export timeout.\n\nExports time out after 30 seconds.');
  });

  it('is just the subject when the whole body is implementation detail', () => {
    expect(draftPrompt('feat(adapters): align opencode adapter (#30)', '## 关联 Issue\n\nRefs #10\n\n## 改动内容\n\n- 用 `--format json`')).toBe(
      'Align opencode adapter.',
    );
    expect(draftPrompt('fix: crash on empty input', '## 背景\n\n空输入时程序崩溃。\n\n## 测试\n\n- [x] 通过')).toBe('Crash on empty input.\n\n空输入时程序崩溃。');
  });
});

describe('taskPrompt', () => {
  const prompt = 'Store records as plain files.';

  it('is the prompt itself when there is no interface', () => {
    expect(taskPrompt({ prompt })).toBe(prompt);
    expect(taskPrompt({ prompt, interface: [] })).toBe(prompt);
  });

  it('appends the interface the acceptance tests use, fenced by language', () => {
    const text = taskPrompt({
      prompt: prompt + '\n',
      interface: [
        { path: 'src/files.ts', newFile: true, declarations: ['export function writeRecord(path: string): void', 'export const LIMIT: number'] },
        { path: 'lib/x.py', declarations: ['def parse(text)'] },
      ],
    });
    expect(text).toBe(
      [
        prompt,
        '',
        '## Interface',
        '',
        'Acceptance tests will check your work. They use the declarations below, so implement them at these paths with these names and signatures; the implementation is up to you.',
        '',
        'src/files.ts (new file)',
        '',
        '```ts',
        'export function writeRecord(path: string): void',
        '',
        'export const LIMIT: number',
        '```',
        '',
        'lib/x.py',
        '',
        '```python',
        'def parse(text)',
        '```',
        '',
      ].join('\n'),
    );
  });
});

describe('draftPrompt with added identifiers', () => {
  it('drops body lines that name code the reference change adds', () => {
    const body = '列表数据在编辑后没有刷新。\n\n改回 invalidateQueries，让列表重新拉取。';
    expect(draftPrompt('fix(mobile): 编辑后刷新列表', body, [], ['invalidateQueries'])).toBe('编辑后刷新列表.\n\n列表数据在编辑后没有刷新。');
  });
});

describe('checkPrompt', () => {
  const files = ['src/auth/login.ts', 'src/auth/login.test.ts'];

  it('accepts a prompt that describes behaviour', () => {
    expect(checkPrompt('Logging in with a username that has spaces returns 500. Fix it.', files)).toEqual([]);
  });

  it('warns when the prompt names changed files or line numbers', () => {
    const codes = (p: string) => checkPrompt(p, files).map((w) => w.code);
    expect(codes('In src/auth/login.ts, trim the username before the lookup.')).toEqual(['mentions-file']);
    expect(codes('Edit login.ts so usernames are trimmed before lookup.')).toEqual(['mentions-file']);
    expect(codes('Add trim() on line 42 of the login handler please.')).toEqual(['mentions-line']);
    expect(codes('See handler.ts:42 for where the lookup happens.')).toEqual(['mentions-line']);
  });

  it('quotes the line that triggered a leak warning', () => {
    const prompt = 'Usernames with spaces fail to log in.\n\nThe lookup happens in login.ts and should trim first.\nSee line 42.';
    expect(checkPrompt(prompt, files)).toEqual([
      { code: 'mentions-file', message: 'names changed file(s): src/auth/login.ts', excerpt: 'The lookup happens in login.ts and should trim first.' },
      { code: 'mentions-line', message: 'refers to a line number', excerpt: 'See line 42.' },
    ]);
    const long = 'x'.repeat(200) + ' login.ts';
    expect(checkPrompt(long, files)[0]?.excerpt).toBe('x'.repeat(117) + '...');
  });

  it('warns when the prompt names code the reference change adds, unless the interface shows it', () => {
    const prompt = 'The list is stale after editing.\n改回 invalidateQueries，让列表重新拉取。';
    expect(checkPrompt(prompt, files, { addedIdentifiers: ['invalidateQueries', 'retryCount'] })).toEqual([
      {
        code: 'mentions-identifier',
        message: 'names code the reference change adds: invalidateQueries',
        excerpt: '改回 invalidateQueries，让列表重新拉取。',
      },
    ]);
    const shown = [{ path: 'src/auth/session.ts', newFile: true, declarations: ['export function invalidateQueries(): void'] }];
    expect(checkPrompt(prompt, files, { addedIdentifiers: ['invalidateQueries'], interface: shown })).toEqual([]);
  });

  it('lets the prompt name files the interface shows', () => {
    const prompt = 'Sessions must expire. Put the session helpers in src/auth/session.ts.';
    const changed = [...files, 'src/auth/session.ts'];
    expect(checkPrompt(prompt, changed).map((w) => w.code)).toEqual(['mentions-file']);
    const shown = [{ path: 'src/auth/session.ts', newFile: true, declarations: ['export function expire(): void'] }];
    expect(checkPrompt(prompt, changed, { interface: shown })).toEqual([]);
  });

  it('warns about short and unedited prompts', () => {
    expect(checkPrompt('Fix it.', files).map((w) => w.code)).toEqual(['too-short']);
    const draft = 'Trim usernames before lookup.';
    expect(checkPrompt(draft, files, { draft }).map((w) => w.code)).toEqual(['unedited-draft']);
  });
});
