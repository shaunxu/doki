import { describe, expect, it } from 'vitest';
import {
  classifyFile,
  globToRegExp,
  matchDirectory,
  pathMatches,
  guessDifficulty,
  guessTaskType,
  hasUsableDescription,
  isDependencySubject,
  isFormattingSubject,
} from './classify.ts';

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
    ['src/__snapshots__/a.test.ts.snap', 'test-support'],
    ['packages/x/src/fixtures/success.jsonl', 'test-support'],
    ['test/fixtures/data.json', 'test-support'],
    ['test/fixtures/helpers.test.ts', 'test'],
    ['test/helpers.ts', 'test'],
    ['pkg/parse/testdata/in.txt', 'test-support'],
    ['src/__mocks__/fs.ts', 'test-support'],
    ['tests/__fixtures__/a.py', 'test-support'],
    ['vendor/lib/parse_test.go', 'generated'],
    ['dist/add.test.js', 'generated'],
    ['node_modules/x/__snapshots__/a.snap', 'generated'],
  ])('classifies %s as %s', (path, kind) => {
    expect(classifyFile(path)).toBe(kind);
  });

  it('adds test-support patterns from globs', () => {
    const extra = ['golden/**', 'src/**/*.expected', 'data/?.csv'].map(globToRegExp);
    expect(classifyFile('golden/out.txt', extra)).toBe('test-support');
    expect(classifyFile('golden/deep/out.txt', extra)).toBe('test-support');
    expect(classifyFile('src/parse.expected', extra)).toBe('test-support');
    expect(classifyFile('src/a/b/parse.expected', extra)).toBe('test-support');
    expect(classifyFile('data/a.csv', extra)).toBe('test-support');
    expect(classifyFile('data/ab.csv', extra)).toBe('source');
    expect(classifyFile('src/golden/out.json', extra)).toBe('source');
    expect(globToRegExp('a.b+(c)').test('a.b+(c)')).toBe(true);
    expect(globToRegExp('a.b').test('axb')).toBe(false);
  });

  it('matches directories and paths for monorepo globs', () => {
    expect(matchDirectory('packages/*', 'packages/a/src/x.test.ts')).toBe('packages/a');
    expect(matchDirectory('packages/*/**', 'packages/a/src/x.test.ts')).toBe('packages/a');
    expect(matchDirectory('web/', 'web/src/x.test.ts')).toBe('web');
    expect(matchDirectory('apps/**/mobile', 'apps/x/mobile/a.ts')).toBe('apps/x/mobile');
    // The file itself is not a directory.
    expect(matchDirectory('packages/*', 'packages/a')).toBeUndefined();
    expect(matchDirectory('web', 'webapp/a.ts')).toBeUndefined();
    expect(pathMatches('web', 'web/a/b.ts')).toBe(true);
    expect(pathMatches('web/**', 'web/a/b.ts')).toBe(true);
    expect(pathMatches('**/*.test.ts', 'web/a/b.test.ts')).toBe(true);
    expect(pathMatches('server', 'web/server.ts')).toBe(false);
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

  it('detects formatting and dependency commits without flagging ordinary ones', () => {
    for (const s of ['style: reformat', 'Reformat with black', 'chore: run prettier', 'fix lint errors']) {
      expect(isFormattingSubject(s)).toBe(true);
    }
    for (const s of ['fix: date formatting in reports', 'feat: add prettier output for the report']) {
      expect(isFormattingSubject(s)).toBe(false);
    }
    for (const s of ['chore(deps): bump vitest', 'build(deps-dev): bump typescript', 'Bump lodash from 4.1 to 4.2', 'Upgrade dependencies']) {
      expect(isDependencySubject(s)).toBe(true);
    }
    for (const s of ['fix: update version check logic', 'feat: upgrade the user flow']) {
      expect(isDependencySubject(s)).toBe(false);
    }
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
