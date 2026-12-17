import type { Command } from 'commander';
import { createDoki } from '@doki/core';
import type { CliContext } from '../context.ts';
import { formatScorecard } from '../format.ts';
import { parseSuiteRef } from './run.ts';

export function registerBaseline(program: Command, { io, adapters }: CliContext): void {
  const baseline = program.command('baseline').description('Manage the baseline each suite is compared against');
  baseline
    .command('set')
    .description("Fix a config's current runs of a suite as its baseline")
    .option('-C, --repo <path>', 'repository', io.cwd)
    .requiredOption('--suite <name[@vN]>', 'suite (latest version unless @vN is given)')
    .requiredOption('--config <id>', 'config whose runs become the baseline')
    .option('--json', 'print the baseline and its scorecard as JSON')
    .action((opts: { repo: string; suite: string; config: string; json?: boolean }) => {
      const { name, version } = parseSuiteRef(opts.suite);
      const result = createDoki({ repo: opts.repo, adapters }).setBaseline({
        suite: name,
        ...(version !== undefined ? { suiteVersion: version } : {}),
        configId: opts.config,
      });
      if (opts.json) {
        io.out(JSON.stringify(result, null, 2));
        return;
      }
      io.out(`Baseline of ${name} set to ${opts.config} (${result.baseline.runIds.length} runs)`);
      io.out('');
      for (const line of formatScorecard(result.scorecard)) io.out(line);
    });
}
