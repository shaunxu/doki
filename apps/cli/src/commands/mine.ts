import { relative } from 'node:path';
import type { Command } from 'commander';
import {
  DEFAULT_THRESHOLDS,
  createDoki,
  hasTestCommand,
  oversizedOnly,
  type Candidate,
  type TestCommands,
  type MineThresholds,
  type VerifyProgress,
  type VerifyResult,
} from '@doki/core';
import type { CliContext } from '../context.ts';
import { parseCount, parsePositive } from '../options.ts';

interface MineFlags {
  repo: string;
  since?: string;
  until?: string;
  all?: boolean;
  json?: boolean;
  minLines?: number;
  maxLines?: number;
  minFiles?: number;
  maxFiles?: number;
  verify?: boolean;
  testCommand?: string;
  setup?: string;
  repeat: number;
  timeout?: number;
  include?: string[];
  exclude?: string[];
}

const short = (sha: string) => sha.slice(0, 7);

function describeCandidate(c: Candidate): string {
  const size = `${c.lines} lines, ${c.fileCount} files`;
  return `  ${short(c.commit)}  ${c.type.padEnd(8)} ${c.difficulty.padEnd(6)} ${size.padEnd(20)} ${c.subject}`;
}

export function registerMine(program: Command, { io, adapters }: CliContext): void {
  program
    .command('mine')
    .description('Find commits in git history that could become tasks (reads git only)')
    .option('-C, --repo <path>', 'repository to scan', io.cwd)
    .option('--since <when>', 'oldest commit to consider: 6m, 2w, 30d, 1y or a git date (default: doki.config, else 6m)')
    .option('--until <when>', 'newest commit to consider')
    .option('--min-lines <n>', `minimum changed lines in source and tests (default: doki.config, else ${DEFAULT_THRESHOLDS.minLines})`, parseCount)
    .option('--max-lines <n>', `maximum changed lines in source and tests (default: doki.config, else ${DEFAULT_THRESHOLDS.maxLines})`, parseCount)
    .option('--min-files <n>', `minimum changed source and test files (default: doki.config, else ${DEFAULT_THRESHOLDS.minFiles})`, parseCount)
    .option('--max-files <n>', `maximum changed source and test files (default: doki.config, else ${DEFAULT_THRESHOLDS.maxFiles})`, parseCount)
    .option('--include <glob...>', 'keep only commits whose source and test files all match these paths (default: doki.config mine.include)')
    .option('--exclude <glob...>', 'leave out commits that touch these paths (default: doki.config mine.exclude)')
    .option('--verify', 'run the fail-to-pass check on each candidate (needs a test command)')
    .option('--test-command <cmd>', 'shell command that runs all tests; {files} expands to the test files (default: doki.config testCommand / testCommands)')
    .option('--setup <cmd>', 'shell command run in each worktree before testing (default: doki.config)')
    .option('--repeat <n>', 'times the reference commit must pass', parsePositive, 3)
    .option('--timeout <seconds>', 'timeout per test run (default: doki.config test timeout, else 600)', parsePositive)
    .option('--all', 'also list excluded commits and why')
    .option('--json', 'print the full result as JSON')
    .action(async (opts: MineFlags) => {
      const doki = createDoki({ repo: opts.repo, adapters });
      const project = (await doki.projectConfig())?.config;
      // Flags override doki.config, which overrides the built-in defaults.
      const rules = project?.mine ?? {};
      const thresholds: Partial<MineThresholds> = {};
      const minLines = opts.minLines ?? rules.minLines;
      const maxLines = opts.maxLines ?? rules.maxLines;
      const minFiles = opts.minFiles ?? rules.minFiles;
      const maxFiles = opts.maxFiles ?? rules.maxFiles;
      if (minLines !== undefined) thresholds.minLines = minLines;
      if (maxLines !== undefined) thresholds.maxLines = maxLines;
      if (minFiles !== undefined) thresholds.minFiles = minFiles;
      if (maxFiles !== undefined) thresholds.maxFiles = maxFiles;
      const since = opts.since ?? rules.since ?? '6m';
      // A --test-command flag replaces both testCommand and testCommands from doki.config.
      const tests: TestCommands = opts.testCommand
        ? { testCommand: opts.testCommand }
        : {
            ...(project?.testCommand ? { testCommand: project.testCommand } : {}),
            ...(project?.testCommands ? { testCommands: project.testCommands } : {}),
          };
      const include = opts.include ?? rules.include;
      const exclude = opts.exclude ?? rules.exclude;
      const setupCommand = opts.setup ?? project?.setupCommand;
      const timeoutSeconds = opts.timeout ?? (project?.timeouts?.test !== undefined ? project.timeouts.test * 60 : 600);
      if (opts.verify && !hasTestCommand(tests)) {
        program.error('error: --verify needs --test-command, or testCommand / testCommands in doki.config.ts', { exitCode: 2 });
      }
      const result = await doki.mine({
        since,
        ...(opts.until ? { until: opts.until } : {}),
        thresholds,
        ...(project?.testSupport ? { testSupport: project.testSupport } : {}),
        ...(include || exclude ? { scope: { ...(include ? { include } : {}), ...(exclude ? { exclude } : {}) } } : {}),
      });

      const kept = result.candidates.filter((c) => c.excluded.length === 0);
      let verification: VerifyResult[] | undefined;
      if (opts.verify) {
        verification = await doki.verify(kept, {
          ...tests,
          ...(setupCommand ? { setupCommand } : {}),
          repeat: opts.repeat,
          timeoutMs: timeoutSeconds * 1000,
          onProgress: (event) => reportProgress(io.err, event),
        });
        const stored = await doki.storeVerified(kept, verification);
        io.err(`Saved ${stored} verified candidates to .doki/candidates.json; next: doki suite draft`);
      }

      if (opts.json) {
        io.out(JSON.stringify(verification ? { ...result, verification } : result, null, 2));
        return;
      }

      const excluded = result.candidates.filter((c) => c.excluded.length > 0);
      io.out(`Scanned ${result.scanned} commits since ${since}: ${kept.length} candidates, ${excluded.length} excluded`);
      if (kept.length > 0) {
        io.out('');
        io.out('Candidates:');
        for (const c of kept) io.out(describeCandidate(c));
      }

      if (excluded.length > 0) {
        const counts = new Map<string, number>();
        for (const c of excluded) for (const e of c.excluded) counts.set(e.reason, (counts.get(e.reason) ?? 0) + 1);
        io.out('');
        io.out('Excluded (a commit can have several reasons):');
        for (const [reason, n] of [...counts].sort((a, b) => b[1] - a[1])) io.out(`  ${reason.padEnd(18)} ${n}`);
        if (opts.all) {
          io.out('');
          for (const c of excluded) {
            io.out(describeCandidate(c));
            for (const e of c.excluded) io.out(`           - ${e.reason}: ${e.detail}`);
          }
        } else {
          io.out('Run with --all to list them.');
        }
        const hint = sizeHint(result.candidates, kept.length);
        if (hint) {
          io.out('');
          io.out(hint);
        }
      }

      if (verification) {
        const accepted = verification.filter((v) => v.accepted);
        io.out('');
        io.out(`Verified ${verification.length} candidates: ${accepted.length} accepted, ${verification.length - accepted.length} rejected`);
        for (const v of verification) {
          const status = v.accepted ? 'accepted' : `rejected  ${v.rejection?.reason}: ${v.rejection?.detail}`;
          io.out(`  ${short(v.commit)}  ${status}`);
          if (!v.accepted) for (const line of describeRejection(v, doki.repo)) io.out(`             ${line}`);
        }
      }
    });
}

/**
 * A hint to raise the size limits when more commits were left out only for their size than were kept,
 * as in histories of squash-merged pull requests.
 */
export function sizeHint(candidates: readonly Candidate[], kept: number): string | undefined {
  const big = oversizedOnly(candidates);
  if (!big || big.count < 3 || big.count <= kept) return undefined;
  const range = (r: { min: number; max: number }) => (r.min === r.max ? `${r.min}` : `${r.min}-${r.max}`);
  return [
    `Hint: ${big.count} commits were left out only for their size (${range(big.lines)} lines, ${range(big.files)} files).`,
    'Histories of squash-merged pull requests tend to have large commits. To include them, raise',
    '--max-lines / --max-files, or set mine.maxLines / mine.maxFiles in doki.config.',
  ].join('\n');
}

const TAIL_LINES = 5;

/**
 * Why a candidate was rejected, from the output of the command that decided it: the last lines of a failed
 * command, and where its complete log is.
 */
export function describeRejection(result: VerifyResult, repo: string): string[] {
  // The deciding command: the last failure (setup, reference run), or the last run (base passing without the fix).
  const attempt = result.attempts.filter((a) => a.timedOut || a.exitCode !== 0).at(-1) ?? result.attempts.at(-1);
  if (!attempt) return [];
  const lines: string[] = [];
  const failed = attempt.timedOut || attempt.exitCode !== 0;
  if (failed && result.rejection?.reason !== 'passes-without-fix') {
    const tail = attempt.outputTail.split('\n').filter((l) => l.trim()).slice(-TAIL_LINES);
    for (const line of tail) lines.push(`| ${line.length > 160 ? `${line.slice(0, 157)}...` : line}`);
  }
  if (attempt.log) lines.push(`log: ${relative(repo, attempt.log) || attempt.log}`);
  return lines;
}

function reportProgress(err: (line: string) => void, event: VerifyProgress): void {
  if (event.type === 'start') err(`[${event.index + 1}/${event.total}] verifying ${short(event.commit)}`);
  else if (event.type === 'attempt') err(`        ${event.phase}${event.phase === 'reference' ? ` run ${event.run}` : ''}`);
}
