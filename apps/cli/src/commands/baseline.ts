import type { Command } from 'commander';
import { createDoki } from '@doki/core';
import { describeSelection } from '@doki/schema';
import type { CliContext } from '../context.ts';
import { formatScorecard } from '../format.ts';
import { selectionOptions, toSelection, type SelectionFlags } from '../options.ts';
import { parseSuiteRef } from './run.ts';

export function registerBaseline(program: Command, { io, adapters }: CliContext): void {
  const baseline = program.command('baseline').description('Manage the baseline each suite is compared against');
  const set = baseline
    .command('set')
    .description("Fix a config's current runs of a suite, or those of one round, as its baseline")
    .option('-C, --repo <path>', 'repository', io.cwd)
    .requiredOption('--suite <name[@vN]>', 'suite (latest version unless @vN is given)')
    .requiredOption('--config <id>', 'config whose runs become the baseline');
  for (const option of selectionOptions()) set.addOption(option);
  set
    .option('--json', 'print the baseline and its scorecard as JSON')
    .action((opts: SelectionFlags & { repo: string; suite: string; config: string; json?: boolean }) => {
      const { name, version } = parseSuiteRef(opts.suite);
      const result = createDoki({ repo: opts.repo, adapters }).setBaseline({
        suite: name,
        ...(version !== undefined ? { suiteVersion: version } : {}),
        configId: opts.config,
        select: toSelection(opts),
      });
      if (opts.json) {
        io.out(JSON.stringify(result, null, 2));
        return;
      }
      io.out(`Baseline of ${name} set to ${opts.config} (${result.baseline.runIds.length} runs)`);
      if (result.selection) io.out(`Counted: ${describeSelection(result.selection)}`);
      io.out('');
      for (const line of formatScorecard(result.scorecard)) io.out(line);
    });
}
