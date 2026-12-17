import type { Command } from 'commander';
import { createDoki } from '@doki/core';
import type { CliContext } from '../context.ts';
import { parseSuiteRef, summarize } from './run.ts';

export function registerJudge(program: Command, { io, adapters }: CliContext): void {
  program
    .command('judge')
    .description('Re-judge recorded runs with the current rules and overwrite their verdicts')
    .option('-C, --repo <path>', 'repository', io.cwd)
    .option('--suite <name[@vN]>', 'only runs of this suite')
    .option('--config <id>', 'only runs of this config')
    .action((opts: { repo: string; suite?: string; config?: string }) => {
      const verdicts = createDoki({ repo: opts.repo, adapters }).judge({
        ...(opts.suite ? { suite: parseSuiteRef(opts.suite) } : {}),
        ...(opts.config ? { configId: opts.config } : {}),
      });
      io.out(`Re-judged ${summarize(verdicts.length, verdicts)}`);
    });
}
