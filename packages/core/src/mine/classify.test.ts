import { describe, expect, it } from 'vitest';
import { classifyFile, guessDifficulty, guessTaskType, hasUsableDescription } from './classify.ts';

describe('classify', () => {
  it.each([
    ['src/auth/login.ts', 'source'],
    ['src/auth/login.test.ts', 'test'],
    ['src/auth/login.spec.js', 'test'],
    ['tests/test_login.py', 'test'],
    ['pkg/login_test.go', 'test'],
    ['src/__tests__/login.ts', 'test'],
    ['app/src/test/java/LoginTest.java', 'test'],
    ['README.md', 'docs'],
    ['docs/guide.html', 'docs'],
    ['pnpm-lock.yaml', 'dependency'],
    ['sub/Cargo.lock', 'dependency'],
    ['dist/index.js', 'generated'],
    ['.github/workflows/ci.yml', 'ci'],
    ['.husky/pre-push', 'ci'],
    ['api/user.pb.go', 'generated'],
    ['src/__snapshots__/a.test.ts.snap', 'generated'],
  ])('classifies %s as %s', (path, kind) => {
    expect(classifyFile(path)).toBe(kind);
  });

  it('guesses task types from messages', () => {
    expect(guessTaskType('fix(auth): trim usernames')).toBe('bugfix');
    expect(guessTaskType('feat: add logout')).toBe('feature');
    expect(guessTaskType('refactor(core): split runner')).toBe('refactor');
    expect(guessTaskType('test: cover edge cases')).toBe('test');
    expect(guessTaskType('docs: add issue templates')).toBe('other');
    expect(guessTaskType('Crash when username has spaces')).toBe('bugfix');
    expect(guessTaskType('Implement CSV export')).toBe('feature');
    expect(guessTaskType('Tweak things')).toBe('other');
  });

  it('grades difficulty by size', () => {
    expect(guessDifficulty(30, 2)).toBe('easy');
    expect(guessDifficulty(80, 3)).toBe('medium');
    expect(guessDifficulty(200, 3)).toBe('hard');
    expect(guessDifficulty(40, 6)).toBe('hard');
  });

  it('rejects generic messages as descriptions', () => {
    expect(hasUsableDescription('fix bug', '')).toBe(false);
    expect(hasUsableDescription('fix: update', '')).toBe(false);
    expect(hasUsableDescription('wip', 'Usernames with spaces crashed the login handler.')).toBe(true);
    expect(hasUsableDescription('fix(auth): trim usernames before lookup', '')).toBe(true);
  });
});
