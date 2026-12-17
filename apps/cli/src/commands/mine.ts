import type { Command } from 'commander';
import { createDoki, type Candidate, type MineThresholds } from '@doki/core';
import type { CliContext } from '../context.ts';
import { parseCount } from '../options.ts';

interface MineFlags {
  repo: string;
  since: string;
  until?: string;
  all?: boolean;
  json?: boolean;
  minLines?: number;
  maxLines?: number;
  minFiles?: number;
  maxFiles?: number;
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
    .option('--since <when>', 'oldest commit to consider: 6m, 2w, 30d, 1y or a git date', '6m')
    .option('--until <when>', 'newest commit to consider')
    .option('--min-lines <n>', 'minimum changed lines in source and tests (default 10)', parseCount)
    .option('--max-lines <n>', 'maximum changed lines in source and tests (default 300)', parseCount)
    .option('--min-files <n>', 'minimum changed source and test files (default 1)', parseCount)
    .option('--max-files <n>', 'maximum changed source and test files (default 8)', parseCount)
    .option('--all', 'also list excluded commits and why')
    .option('--json', 'print the full result as JSON')
    .action(async (opts: MineFlags) => {
      const thresholds: Partial<MineThresholds> = {};
      if (opts.minLines !== undefined) thresholds.minLines = opts.minLines;
      if (opts.maxLines !== undefined) thresholds.maxLines = opts.maxLines;
      if (opts.minFiles !== undefined) thresholds.minFiles = opts.minFiles;
      if (opts.maxFiles !== undefined) thresholds.maxFiles = opts.maxFiles;

      const doki = createDoki({ repo: opts.repo, adapters });
      const result = await doki.mine({
        since: opts.since,
        ...(opts.until ? { until: opts.until } : {}),
        thresholds,
      });

      if (opts.json) {
        io.out(JSON.stringify(result, null, 2));
        return;
      }

      const kept = result.candidates.filter((c) => c.excluded.length === 0);
      const excluded = result.candidates.filter((c) => c.excluded.length > 0);
      io.out(`Scanned ${result.scanned} commits since ${opts.since}: ${kept.length} candidates, ${excluded.length} excluded`);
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
      }
    });
}
