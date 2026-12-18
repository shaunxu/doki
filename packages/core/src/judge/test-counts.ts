import type { TestCounts } from '@doki/schema';

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

const counts = (passed: number, failed: number): TestCounts | undefined =>
  passed + failed > 0 ? { passed, failed, total: passed + failed } : undefined;
const pick = (text: string, pattern: RegExp): number => Number(text.match(pattern)?.[1] ?? 0);
const lastMatch = (log: string, pattern: RegExp): string | undefined => [...log.matchAll(pattern)].at(-1)?.[1];

type Parser = (log: string) => TestCounts | undefined;

/** Vitest: "Tests  13 failed | 3 passed | 1 skipped (17)". */
const vitest: Parser = (log) => {
  const line = lastMatch(log, /^[ \t]*Tests[ \t]+(.*\(\d+\))[ \t]*$/gm);
  return line === undefined ? undefined : counts(pick(line, /(\d+) passed/), pick(line, /(\d+) failed/));
};

/** Jest: "Tests:       1 failed, 2 skipped, 5 passed, 8 total". */
const jest: Parser = (log) => {
  const line = lastMatch(log, /^[ \t]*Tests:[ \t]+(.*\d+ total)[ \t]*$/gm);
  return line === undefined ? undefined : counts(pick(line, /(\d+) passed/), pick(line, /(\d+) failed/));
};

/** pytest: "==== 2 failed, 5 passed, 1 skipped in 0.12s ====", or without the rules in quiet mode. Errors count as failures. */
const pytest: Parser = (log) => {
  const line = lastMatch(log, /^=*[ \t]*((?:\d+ [a-z]+(?:, )?)+) in [\d.]+s\b/gm);
  if (line === undefined || !/\d+ (passed|failed|errors?)\b/.test(line)) return undefined;
  return counts(pick(line, /(\d+) passed/), pick(line, /(\d+) failed/) + pick(line, /(\d+) errors?\b/));
};

/** cargo test: one "test result: ok. 3 passed; 1 failed; ..." line per test binary, summed. */
const cargo: Parser = (log) => {
  const lines = [...log.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed;/gm)];
  if (lines.length === 0) return undefined;
  return counts(
    lines.reduce((n, m) => n + Number(m[1]), 0),
    lines.reduce((n, m) => n + Number(m[2]), 0),
  );
};

/** go test -v: top-level "--- PASS: TestX" / "--- FAIL: TestX" lines (subtests are indented). */
const goTest: Parser = (log) => {
  const results = [...log.matchAll(/^--- (PASS|FAIL): /gm)].map((m) => m[1]);
  if (results.length === 0) return undefined;
  return counts(results.filter((r) => r === 'PASS').length, results.filter((r) => r === 'FAIL').length);
};

/** Mocha: "  5 passing (20ms)" and "  2 failing". */
const mocha: Parser = (log) => {
  const passing = lastMatch(log, /^[ \t]*(\d+) passing \(/gm);
  if (passing === undefined) return undefined;
  return counts(Number(passing), Number(lastMatch(log, /^[ \t]*(\d+) failing[ \t]*$/gm) ?? 0));
};

/** node:test, TAP ("# pass 3") or spec reporter ("ℹ pass 3"). */
const nodeTest: Parser = (log) => {
  const pass = lastMatch(log, /^(?:#|ℹ) pass (\d+)[ \t]*$/gm);
  if (pass === undefined) return undefined;
  return counts(Number(pass), Number(lastMatch(log, /^(?:#|ℹ) fail (\d+)[ \t]*$/gm) ?? 0));
};

const PARSERS: Parser[] = [vitest, jest, pytest, cargo, goTest, mocha, nodeTest];

/**
 * Counts passed and failed test cases from the summary a test runner prints: Vitest, Jest, pytest, cargo test,
 * go test -v, Mocha and node:test are recognised. Skipped tests are left out. Undefined when no summary is
 * recognised or it counts no tests; this never affects whether a run passes.
 */
export function parseTestCounts(output: string): TestCounts | undefined {
  const log = output.replace(ANSI, '');
  for (const parse of PARSERS) {
    const found = parse(log);
    if (found) return found;
  }
  return undefined;
}

/** The acceptance-test section of a reference log, as the runner writes it. */
export function referenceAcceptanceOutput(referenceLog: string): string | undefined {
  const start = referenceLog.indexOf('== acceptance tests:');
  if (start === -1) return undefined;
  const end = referenceLog.indexOf('\n== ', start + 1);
  return referenceLog.slice(start, end === -1 ? undefined : end);
}
