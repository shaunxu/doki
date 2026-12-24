import { describe, expect, it } from 'vitest';
import { hasTestCommand, resolveTestCommand } from './test-command.ts';

describe('resolveTestCommand', () => {
  const rules = [
    { match: 'packages/*', command: 'npx vitest run {files}' },
    { match: 'mobile', command: 'npx jest {files}' },
  ];

  it('fills a single command like fillTestCommand', () => {
    expect(resolveTestCommand({ testCommand: 'node {files}' }, ['test/a b.js', 'test/c.js'])).toEqual({
      ok: true,
      command: "node 'test/a b.js' test/c.js",
    });
  });

  it('runs each package in its directory with relative paths, in order of first appearance', () => {
    const result = resolveTestCommand({ testCommands: rules }, [
      'packages/core/src/a.test.ts',
      'mobile/src/b.test.ts',
      'packages/core/src/c.test.ts',
      'packages/ui/d.test.ts',
    ]);
    expect(result).toEqual({
      ok: true,
      command:
        "(cd packages/core && npx vitest run src/a.test.ts src/c.test.ts) && (cd mobile && npx jest src/b.test.ts) && (cd packages/ui && npx vitest run d.test.ts)",
    });
    expect(resolveTestCommand({ testCommands: rules }, ['mobile/b.test.ts'])).toEqual({ ok: true, command: '(cd mobile && npx jest b.test.ts)' });
  });

  it('uses the first matching rule and falls back to testCommand at the root', () => {
    const result = resolveTestCommand(
      { testCommand: 'pnpm test {files}', testCommands: [{ match: 'packages/special', command: 'make test' }, ...rules] },
      ['packages/special/x.test.ts', 'scripts/y.test.ts'],
    );
    expect(result).toEqual({ ok: true, command: '(cd packages/special && make test) && (pnpm test scripts/y.test.ts)' });
  });

  it('reports test files no command can run', () => {
    expect(resolveTestCommand({ testCommands: rules }, ['server/a_test.go', 'packages/x/a.test.ts', 'cli/b_test.go'])).toEqual({
      ok: false,
      unmatched: ['server/a_test.go', 'cli/b_test.go'],
    });
    expect(resolveTestCommand({}, [])).toEqual({ ok: false, unmatched: [] });
    expect(hasTestCommand({})).toBe(false);
    expect(hasTestCommand({ testCommands: [] })).toBe(false);
    expect(hasTestCommand({ testCommands: rules })).toBe(true);
  });
});
