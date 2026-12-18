import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTestCounts, referenceAcceptanceOutput } from './test-counts.ts';

const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const twoOfThree = { passed: 2, failed: 1, total: 3 };

describe('parseTestCounts', () => {
  // Each recorded run has 2 passing, 1 failing and 1 skipped test; skipped tests are left out.
  it.each(['vitest.txt', 'jest.txt', 'mocha.txt', 'node-spec.txt', 'node-tap.txt'])('reads the summary of %s', (name) => {
    expect(parseTestCounts(fixture(name))).toEqual(twoOfThree);
  });

  it('counts pytest errors as failures', () => {
    expect(parseTestCounts(fixture('pytest.txt'))).toEqual({ passed: 2, failed: 2, total: 4 });
    expect(parseTestCounts('..F\n1 failed, 2 passed in 0.03s\n')).toEqual(twoOfThree);
  });

  it('counts top-level go tests only', () => {
    expect(parseTestCounts(fixture('go-test.txt'))).toEqual({ passed: 2, failed: 1, total: 3 });
  });

  it('sums every cargo test binary', () => {
    expect(parseTestCounts(fixture('cargo-test.txt'))).toEqual({ passed: 2, failed: 1, total: 3 });
  });

  it('ignores colours and takes the last summary', () => {
    const coloured = ' \x1b[2m     Tests \x1b[22m \x1b[1m\x1b[31m1 failed\x1b[39m\x1b[22m\x1b[2m | \x1b[22m\x1b[1m\x1b[32m2 passed\x1b[39m\x1b[22m\x1b[90m (3)\x1b[39m\n';
    expect(parseTestCounts(coloured)).toEqual(twoOfThree);
    expect(parseTestCounts('      Tests  4 failed (4)\n...\n      Tests  2 passed | 1 failed (3)\n')).toEqual(twoOfThree);
  });

  it('gives nothing for unknown output or when no test ran', () => {
    expect(parseTestCounts('')).toBeUndefined();
    expect(parseTestCounts('make: *** [check] Error 1\n')).toBeUndefined();
    expect(parseTestCounts('      Tests  3 skipped (3)\n')).toBeUndefined();
    expect(parseTestCounts('ok  \texample.com/math\t0.002s\n')).toBeUndefined();
  });
});

describe('referenceAcceptanceOutput', () => {
  it('finds the acceptance-test section of a reference log', () => {
    const log = '== setup: pnpm i (exit 0)\n      Tests  9 passed (9)\n\n== acceptance tests: pnpm test (exit 0)\n      Tests  3 passed (3)\n\n== build: pnpm build (exit 0)\ndone\n';
    expect(parseTestCounts(referenceAcceptanceOutput(log)!)).toEqual({ passed: 3, failed: 0, total: 3 });
    expect(referenceAcceptanceOutput('cannot check out abc\n')).toBeUndefined();
  });
});
