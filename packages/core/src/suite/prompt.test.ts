import { describe, expect, it } from 'vitest';
import { checkPrompt, draftPrompt, taskPrompt } from './prompt.ts';

describe('draftPrompt', () => {
  it('cleans up the commit message', () => {
    expect(draftPrompt('fix(auth): trim usernames before lookup (#42)', '')).toBe('Trim usernames before lookup.');
    expect(
      draftPrompt('feat: add CSV export', 'Users need to export reports.\n\nSigned-off-by: A <a@b.c>\nCo-Authored-By: B <b@c.d>'),
    ).toBe('Add CSV export.\n\nUsers need to export reports.');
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

  it('warns about short and unedited prompts', () => {
    expect(checkPrompt('Fix it.', files).map((w) => w.code)).toEqual(['too-short']);
    const draft = 'Trim usernames before lookup.';
    expect(checkPrompt(draft, files, draft).map((w) => w.code)).toEqual(['unedited-draft']);
  });
});
