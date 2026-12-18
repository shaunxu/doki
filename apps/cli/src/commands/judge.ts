import type { Command } from 'commander';
import { createDoki } from '@doki/core';
import type { CliContext } from '../context.ts';
import { describeCheating, parseSuiteRef, summarize } from './run.ts';

export function registerJudge(program: Command, { io, adapters }: CliContext): void {
  program
    .command('judge')
    .description('Re-judge recorded runs with the current rules and overwrite their verdicts')
    .option('-C, --repo <path>', 'repository', io.cwd)
    .option('--suite <name[@vN]>', 'only runs of this suite')
    .option('--config <id>', 'only runs of this config')
    .action(async (opts: { repo: string; suite?: string; config?: string }) => {
      const judged = await createDoki({ repo: opts.repo, adapters }).judge({
        ...(opts.suite ? { suite: parseSuiteRef(opts.suite) } : {}),
        ...(opts.config ? { configId: opts.config } : {}),
      });
      const verdicts = judged.map((j) => j.verdict);
      io.out(`Re-judged ${summarize(verdicts.length, verdicts)}`);
      const cheated = judged.filter((j) => j.verdict.failures.includes('cheating'));
      if (cheated.length > 0) {
        io.out(`${cheated.length} run(s) judged as cheating:`);
        for (const { run } of cheated) {
          io.out(`  ${run.id}  ${run.configId}  ${run.taskId} #${run.attempt}`);
          for (const line of describeCheating(run)) io.out(line);
        }
      }
    });
}
