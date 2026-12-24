import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { git } from '../git/git.ts';
import { mine } from '../mine/mine.ts';
import { verify, verifyCandidate, type VerifyProgress, type VerifyTarget } from './verify.ts';

// A tiny project whose "test runner" is plain node, so tests need no install step.
const addV1 = 'module.exports = (a, b) => a - b;\n';
const addV2 = 'module.exports = (a, b) => a + b;\n';
const addTest = `const add = require('../src/add.cjs');
if (add(1, 2) !== 3) { console.error('add(1, 2) should be 3'); process.exit(1); }
`;
// Passes on the first run, fails on the second: a flaky test.
const flakyTest = `const fs = require('node:fs');
const n = fs.existsSync('.runs') ? Number(fs.readFileSync('.runs', 'utf8')) + 1 : 1;
fs.writeFileSync('.runs', String(n));
process.exit(n === 2 ? 1 : 0);
`;
const TEST_COMMAND = 'for f in {files}; do node "$f" || exit 1; done';

const target = (commit: string, parent: string | undefined, tests = ['test/add.test.cjs']): VerifyTarget => ({
  commit,
  parent,
  files: [{ path: 'src/add.cjs', kind: 'source' }, ...tests.map((path) => ({ path, kind: 'test' as const }))],
});

describe('verify', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function setup() {
    repo = await createTempRepo([{ message: 'feat: add with a bug', files: { 'src/add.cjs': addV1 } }]);
    const parent = await repo.git('rev-parse', 'HEAD');
    return { r: repo, parent };
  }

  it('accepts a commit whose tests fail before and pass after', async () => {
    const { r, parent } = await setup();
    const fix = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const result = await verifyCandidate(r.path, target(fix, parent), { testCommand: TEST_COMMAND, repeat: 3 });
    expect(result).toMatchObject({ accepted: true, testFiles: ['test/add.test.cjs'] });
    expect(result.testCommand).toBe('for f in test/add.test.cjs; do node "$f" || exit 1; done');
    expect(result.attempts.map((a) => [a.phase, a.exitCode])).toEqual([
      ['reference', 0],
      ['reference', 0],
      ['reference', 0],
      ['base', 1],
    ]);
    expect(result.attempts[3]?.outputTail).toContain('add(1, 2) should be 3');
  });

  it('rejects tests that already pass on the old code', async () => {
    const { r, parent } = await setup();
    const weak = 'require("../src/add.cjs"); process.exit(0);\n';
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': weak } });
    const result = await verifyCandidate(r.path, target(c, parent), { testCommand: TEST_COMMAND });
    expect(result.rejection?.reason).toBe('passes-without-fix');
  });

  it('drops the test data in with the tests on the old code', async () => {
    const { r, parent } = await setup();
    // The test only checks the fixture, so it passes on the old code as soon as the fixture is there.
    const readsFixture = "const fs = require('node:fs'); process.exit(fs.readFileSync('test/fixtures/sum.txt', 'utf8') === '3' ? 0 : 1);\n";
    const weak = await r.commit({
      message: 'fix: add numbers correctly',
      files: { 'src/add.cjs': addV2, 'test/add.test.cjs': readsFixture, 'test/fixtures/sum.txt': '3' },
    });
    const files = [...target(weak, parent).files, { path: 'test/fixtures/sum.txt', kind: 'test-support' as const }];
    const result = await verifyCandidate(r.path, { commit: weak, parent, files }, { testCommand: TEST_COMMAND, repeat: 1 });
    expect(result.rejection?.reason).toBe('passes-without-fix');
    expect(result.supportFiles).toEqual(['test/fixtures/sum.txt']);
    // Only the tests go to the test command.
    expect(result.testCommand).toBe('for f in test/add.test.cjs; do node "$f" || exit 1; done');
  });

  it('keeps the complete output of each command when given a log directory', async () => {
    const { r, parent } = await setup();
    const fix = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const logDir = join(r.path, '.doki', 'verify');
    const options = { testCommand: TEST_COMMAND, setupCommand: 'echo installing', repeat: 2, logDir };
    const result = await verifyCandidate(r.path, target(fix, parent), options);
    const dir = join(logDir, fix);
    expect(result.attempts.map((a) => a.log)).toEqual(['setup.log', 'reference-1.log', 'reference-2.log', 'base.log'].map((f) => join(dir, f)));
    expect(readFileSync(join(dir, 'setup.log'), 'utf8')).toBe('installing\n');
    expect(readFileSync(join(dir, 'base.log'), 'utf8')).toContain('add(1, 2) should be 3');

    // Any way of naming the commit logs to the same place, and nothing outside the log directory is touched.
    const outside = join(r.path, 'keep.txt');
    writeFileSync(outside, 'keep');
    const byRef = await verifyCandidate(r.path, target('HEAD', parent), { ...options, setupCommand: undefined, repeat: 1 });
    expect(byRef.attempts[0]?.log).toBe(join(dir, 'reference-1.log'));
    await expect(verifyCandidate(r.path, target('../../keep.txt', parent), options)).rejects.toThrow();
    expect(readFileSync(outside, 'utf8')).toBe('keep');

    // Verifying again replaces the commit's logs.
    await verifyCandidate(r.path, target(fix, parent), { ...options, setupCommand: undefined, repeat: 1 });
    expect(existsSync(join(dir, 'setup.log'))).toBe(false);
    expect(existsSync(join(dir, 'reference-2.log'))).toBe(false);
    expect(existsSync(join(dir, 'reference-1.log'))).toBe(true);
  });

  it('rejects flaky tests', async () => {
    const { r, parent } = await setup();
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': flakyTest } });
    const result = await verifyCandidate(r.path, target(c, parent), { testCommand: TEST_COMMAND, repeat: 3 });
    expect(result.rejection).toEqual({ reason: 'flaky', detail: 'tests passed 2 of 3 times on the reference commit' });
  });

  it('rejects when the reference commit cannot pass, setup fails or tests hang', async () => {
    const { r, parent } = await setup();
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const t = target(c, parent);

    expect((await verifyCandidate(r.path, t, { testCommand: 'exit 1' })).rejection?.reason).toBe('reference-fails');

    const setupFailed = await verifyCandidate(r.path, t, { testCommand: TEST_COMMAND, setupCommand: 'echo boom; exit 2' });
    expect(setupFailed.rejection).toEqual({ reason: 'setup-failed', detail: 'setup command exited with 2' });
    expect(setupFailed.attempts[0]?.outputTail).toContain('boom');

    const hung = await verifyCandidate(r.path, t, { testCommand: 'sleep 5', timeoutMs: 200 });
    expect(hung.rejection?.reason).toBe('timeout');
  });

  it('runs the setup command inside the worktree before testing', async () => {
    const { r, parent } = await setup();
    const needsSetup = `require('node:fs').accessSync('.installed');\n${addTest}`;
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': needsSetup } });
    const result = await verifyCandidate(r.path, target(c, parent), { testCommand: TEST_COMMAND, setupCommand: 'touch .installed' });
    expect(result.accepted).toBe(true);
    expect(result.attempts[0]?.phase).toBe('setup');
  });

  it('handles commits without a parent or without test files', async () => {
    const { r, parent } = await setup();
    expect((await verifyCandidate(r.path, target(parent, undefined), { testCommand: TEST_COMMAND })).rejection?.reason).toBe('no-parent');
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2 } });
    expect((await verifyCandidate(r.path, target(c, parent), { testCommand: TEST_COMMAND })).rejection?.reason).toBe('no-test-files');
  });

  it('rejects invalid options', async () => {
    const { r, parent } = await setup();
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    await expect(verifyCandidate(r.path, target(c, parent), { testCommand: TEST_COMMAND, repeat: 0 })).rejects.toThrow(RangeError);
    await expect(verifyCandidate(r.path, target(c, parent), { testCommand: TEST_COMMAND, timeoutMs: 0 })).rejects.toThrow(RangeError);
  });

  it('cleans up its worktrees', async () => {
    const { r, parent } = await setup();
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const marker = join(r.path, '.wt');
    await verifyCandidate(r.path, target(c, parent), { testCommand: `pwd > '${marker}'; ${TEST_COMMAND}`, repeat: 1 });
    const worktreePath = readFileSync(marker, 'utf8').trim();
    expect(worktreePath).not.toBe('');
    expect(existsSync(worktreePath)).toBe(false);
    expect(await git(r.path, ['worktree', 'list', '--porcelain'])).not.toContain(worktreePath);
  });

  it('verifies mined candidates in order and reports progress', async () => {
    const { r } = await setup();
    await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const kept = (await mine(r.path)).candidates.filter((c) => c.excluded.length === 0);
    expect(kept).toHaveLength(0); // too small for the default thresholds
    const all = (await mine(r.path, { thresholds: { minLines: 1 } })).candidates.filter((c) => c.excluded.length === 0);
    const events: VerifyProgress['type'][] = [];
    const results = await verify(r.path, all, { testCommand: TEST_COMMAND, repeat: 1, onProgress: (e) => events.push(e.type) });
    expect(results.map((x) => x.accepted)).toEqual([true]);
    expect(events).toEqual(['start', 'attempt', 'attempt', 'done']);
  });

  it('stops when aborted', async () => {
    const { r, parent } = await setup();
    const c = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('stop')), 200);
    await expect(verifyCandidate(r.path, target(c, parent), { testCommand: 'sleep 5', signal: controller.signal })).rejects.toThrow('stop');
  });
  it('runs per-package test commands in the package directory', async () => {
    repo = await createTempRepo([{ message: 'feat: add with a bug', files: { 'pkgs/math/src/add.cjs': addV1 } }]);
    const parent = await repo.git('rev-parse', 'HEAD');
    const fix = await repo.commit({
      message: 'fix: add numbers correctly',
      files: { 'pkgs/math/src/add.cjs': addV2, 'pkgs/math/test/add.test.cjs': addTest },
    });
    const files = [
      { path: 'pkgs/math/src/add.cjs', kind: 'source' as const },
      { path: 'pkgs/math/test/add.test.cjs', kind: 'test' as const },
    ];
    // The test requires '../src/add.cjs', and `node` resolves it relative to the file wherever it runs;
    // checking the working directory proves the command ran inside the package.
    const command = 'test "$(basename "$PWD")" = math && for f in {files}; do node "$f" || exit 1; done';
    const result = await verifyCandidate(repo.path, { commit: fix, parent, files }, { testCommands: [{ match: 'pkgs/*', command }], repeat: 1 });
    expect(result).toMatchObject({ accepted: true, testFiles: ['pkgs/math/test/add.test.cjs'] });
    expect(result.testCommand).toBe(`(cd pkgs/math && ${command.replace('{files}', 'test/add.test.cjs')})`);
  });

  it('rejects tests that cannot run here without blaming the reference', async () => {
    const { r, parent } = await setup();
    const fix = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const unmatched = await verifyCandidate(r.path, target(fix, parent), { testCommands: [{ match: 'web', command: 'node {files}' }] });
    expect(unmatched.rejection).toEqual({ reason: 'cannot-run', detail: 'no test command matches test/add.test.cjs' });
    expect(unmatched.attempts).toEqual([]);

    // Exit code 125, as with git bisect, says the environment cannot run the tests: one attempt, no base run.
    const skipped = await verifyCandidate(r.path, target(fix, parent), { testCommand: 'exit 125', repeat: 3 });
    expect(skipped.rejection?.reason).toBe('cannot-run');
    expect(skipped.attempts.map((a) => [a.phase, a.exitCode])).toEqual([['reference', 125]]);

    await expect(verifyCandidate(r.path, target(fix, parent), {})).rejects.toThrow(/testCommand or testCommands/);
  });
  it('creates its worktrees in the given work directory', async () => {
    const { r, parent } = await setup();
    const fix = await r.commit({ message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    const workDir = join(r.path, '..', `${r.path.split('/').pop()}-work`);
    try {
      const result = await verifyCandidate(r.path, target(fix, parent), { testCommand: 'pwd -P', repeat: 1, workDir });
      expect(result.attempts[0]?.outputTail.trim()).toMatch(new RegExp(`/${r.path.split('/').pop()}-work/doki-wt-[^/]+$`));
      expect(readdirSync(workDir)).toEqual([]);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
