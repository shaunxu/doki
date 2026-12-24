import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../git/git.ts';
import { existingPaths, withWorktree } from '../git/worktree.ts';
import { runShell, type ShellResult } from '../util/process.ts';
import { CANNOT_RUN_EXIT_CODE, hasTestCommand, resolveTestCommand, type TestCommands } from './test-command.ts';
import type { ChangedFile } from '../mine/mine.ts';

export const VERIFY_REJECTIONS = [
  'no-parent',
  'no-test-files',
  'setup-failed',
  'cannot-run',
  'timeout',
  'reference-fails',
  'flaky',
  'passes-without-fix',
] as const;
export type VerifyRejection = (typeof VERIFY_REJECTIONS)[number];

export interface VerifyOptions extends TestCommands {
  /**
   * Shell command that runs the acceptance tests. `{files}` is replaced with the quoted test file paths.
   * `testCommands` adds per-directory commands for monorepos; at least one of the two is needed.
   */
  testCommand?: string;
  /** Optional shell command run once per worktree before testing, e.g. `pnpm install --frozen-lockfile`. */
  setupCommand?: string;
  /** How many times the reference commit must pass. Default 3. */
  repeat?: number;
  /** Per test run. Default 10 minutes. */
  timeoutMs?: number;
  /** For the setup command. Default 15 minutes. */
  setupTimeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (event: VerifyProgress) => void;
  /**
   * Keep the complete output of every command here: `<logDir>/<commit>/setup.log`, `reference-<n>.log`, `base.log`.
   * A commit's directory is replaced each time it is verified.
   */
  logDir?: string;
  /** Where the throwaway worktrees go. Default: the system temp directory. */
  workDir?: string;
}

/** A commit to verify; a mine `Candidate` fits. */
export interface VerifyTarget {
  commit: string;
  parent: string | undefined;
  files: Pick<ChangedFile, 'path' | 'kind'>[];
}

export type VerifyPhase = 'setup' | 'reference' | 'base';

export interface VerifyAttempt {
  phase: VerifyPhase;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** Last part of the combined output, for diagnosing rejections. */
  outputTail: string;
  /** Absolute path of the complete output, when `logDir` was given. */
  log?: string;
}

export interface VerifyResult {
  commit: string;
  parent: string | undefined;
  /** Test files taken from the reference commit. */
  testFiles: string[];
  /** Files the tests read (fixtures, snapshots, ...) taken from the reference commit with them. Absent in results stored by older versions. */
  supportFiles?: string[];
  /** The test command with `{files}` filled in. */
  testCommand: string;
  accepted: boolean;
  rejection?: { reason: VerifyRejection; detail: string };
  attempts: VerifyAttempt[];
}

export type VerifyProgress =
  | { type: 'start'; commit: string; index: number; total: number }
  | { type: 'attempt'; commit: string; phase: VerifyPhase; run: number }
  | { type: 'done'; result: VerifyResult; index: number; total: number };

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_SETUP_TIMEOUT_MS = 15 * 60_000;
const TAIL = 4000;

const toAttempt = (phase: VerifyPhase, r: ShellResult, log: string | undefined): VerifyAttempt => ({
  phase,
  exitCode: r.exitCode,
  timedOut: r.timedOut,
  durationMs: r.durationMs,
  outputTail: r.output.slice(-TAIL),
  ...(log ? { log } : {}),
});

/**
 * Fail-to-pass check for one commit, in a throwaway worktree:
 * the reference commit must pass its tests `repeat` times, and the parent's
 * code with the reference tests dropped in must fail.
 */
export async function verifyCandidate(repo: string, target: VerifyTarget, options: VerifyOptions): Promise<VerifyResult> {
  const repeat = options.repeat ?? 3;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(repeat) || repeat < 1) throw new RangeError(`repeat must be a positive integer, got ${repeat}`);
  if (!(timeoutMs > 0)) throw new RangeError(`timeoutMs must be positive, got ${timeoutMs}`);
  if (!hasTestCommand(options)) throw new TypeError('verify needs testCommand or testCommands');
  // Resolve once: a symbolic name such as `HEAD` would mean something else inside the worktree.
  const commit = await git(repo, ['rev-parse', '--verify', `${target.commit}^{commit}`]);
  const declared = target.files.filter((f) => f.kind === 'test').map((f) => f.path);
  const support = await existingPaths(repo, commit, target.files.filter((f) => f.kind === 'test-support').map((f) => f.path));
  const attempts: VerifyAttempt[] = [];
  const base = { commit: target.commit, parent: target.parent, supportFiles: support, attempts };
  const reject = (reason: VerifyRejection, detail: string, testFiles: string[] = declared, testCommand = options.testCommand ?? '') => ({
    ...base,
    testFiles,
    testCommand,
    accepted: false,
    rejection: { reason, detail },
  });

  if (!target.parent) return reject('no-parent', 'the commit has no parent to start from');
  const testFiles = await existingPaths(repo, commit, declared);
  if (testFiles.length === 0) return reject('no-test-files', 'the commit has no test files left to run');
  const resolved = resolveTestCommand(options, testFiles);
  if (!resolved.ok) {
    return reject('cannot-run', `no test command matches ${resolved.unmatched.join(', ')}`, testFiles);
  }
  const testCommand = resolved.command;
  const parent = await git(repo, ['rev-parse', '--verify', `${target.parent}^{commit}`]);

  // Named by the resolved commit id, never by the caller's string (which could be `../x`).
  const logDir = options.logDir ? join(options.logDir, commit) : undefined;
  if (logDir) {
    await rm(logDir, { recursive: true, force: true });
    await mkdir(logDir, { recursive: true });
  }

  return withWorktree(repo, commit, async (worktree) => {
    const run = async (phase: VerifyPhase, command: string, timeout: number, n = 1) => {
      options.signal?.throwIfAborted();
      options.onProgress?.({ type: 'attempt', commit: target.commit, phase, run: n });
      const log = logDir ? join(logDir, phase === 'reference' ? `reference-${n}.log` : `${phase}.log`) : undefined;
      const result = await runShell(command, {
        cwd: worktree.path,
        timeoutMs: timeout,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(log ? { outputFile: log } : {}),
      });
      options.signal?.throwIfAborted();
      const attempt = toAttempt(phase, result, log);
      attempts.push(attempt);
      return attempt;
    };

    if (options.setupCommand) {
      const setup = await run('setup', options.setupCommand, options.setupTimeoutMs ?? DEFAULT_SETUP_TIMEOUT_MS);
      if (setup.exitCode !== 0) {
        const why = setup.timedOut ? 'timed out' : `exited with ${setup.exitCode}`;
        return reject('setup-failed', `setup command ${why}`, testFiles, testCommand);
      }
    }

    let passes = 0;
    for (let i = 1; i <= repeat; i++) {
      const attempt = await run('reference', testCommand, timeoutMs, i);
      if (attempt.timedOut) {
        return reject('timeout', `tests timed out on the reference commit after ${timeoutMs} ms`, testFiles, testCommand);
      }
      if (attempt.exitCode === CANNOT_RUN_EXIT_CODE) {
        return reject(
          'cannot-run',
          `the test command exited with ${CANNOT_RUN_EXIT_CODE}: the tests cannot run in this environment`,
          testFiles,
          testCommand,
        );
      }
      if (attempt.exitCode === 0) passes++;
    }
    if (passes === 0) {
      return reject(
        'reference-fails',
        'tests fail on the reference commit itself; the environment may not be reproducible',
        testFiles,
        testCommand,
      );
    }
    if (passes < repeat) {
      return reject('flaky', `tests passed ${passes} of ${repeat} times on the reference commit`, testFiles, testCommand);
    }

    // Old code, new tests (with the data they read): they must fail, otherwise they cannot tell a fix from no fix.
    // A timeout counts as failing here: the bug being fixed may well be a hang.
    await worktree.checkout(parent);
    await git(worktree.path, ['checkout', commit, '--', ...testFiles, ...support]);
    const before = await run('base', testCommand, timeoutMs);
    if (before.exitCode === 0) {
      return reject('passes-without-fix', 'tests already pass on the parent commit, so they cannot detect the change', testFiles, testCommand);
    }

    return { ...base, testFiles, testCommand, accepted: true };
  }, options.workDir);
}

/** Verifies candidates one at a time, so test suites never compete for ports or CPU. */
export async function verify(repo: string, targets: readonly VerifyTarget[], options: VerifyOptions): Promise<VerifyResult[]> {
  const results: VerifyResult[] = [];
  for (const [index, target] of targets.entries()) {
    options.onProgress?.({ type: 'start', commit: target.commit, index, total: targets.length });
    const result = await verifyCandidate(repo, target, options);
    results.push(result);
    options.onProgress?.({ type: 'done', result, index, total: targets.length });
  }
  return results;
}
