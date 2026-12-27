import { InvalidArgumentError, type Command } from 'commander';
import { createDoki } from '@doki/core';
import type { RegressRules } from '@doki/schema';
import type { CliContext } from '../context.ts';
import { formatReport } from '../format.ts';
import { parseCount, selectionOptions, toSelection, type SelectionFlags } from '../options.ts';

function parseRatio(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new InvalidArgumentError('expected a non-negative number');
  return n;
}

interface RegressFlags extends SelectionFlags {
  repo: string;
  suite: string;
  config: string;
  json?: boolean;
  maxPassRateDrop?: number;
  maxCostRatio?: number;
  maxRegressedTasks?: number;
}

export function registerRegress(program: Command, { io, adapters }: CliContext): void {
  const regress = program
    .command('regress')
    .description("Compare a config with the suite's baseline; exits with 1 when it does not meet the rules")
    .option('-C, --repo <path>', 'repository', io.cwd)
    .requiredOption('--suite <name>', 'suite with a baseline')
    .requiredOption('--config <id>', 'config to compare');
  for (const option of selectionOptions()) regress.addOption(option);
  regress
    .option('--max-pass-rate-drop <fraction>', 'allowed pass rate drop, e.g. 0.05 (default: doki.config, else 0.05)', parseRatio)
    .option('--max-cost-ratio <ratio>', 'allowed average cost relative to the baseline (default: doki.config, else 1.2)', parseRatio)
    .option('--max-regressed-tasks <n>', 'allowed regressed tasks (default: doki.config, else 2)', parseCount)
    .option('--json', 'print the full report as JSON')
    .action(async (opts: RegressFlags) => {
      const rules: RegressRules = {
        ...(opts.maxPassRateDrop !== undefined ? { maxPassRateDrop: opts.maxPassRateDrop } : {}),
        ...(opts.maxCostRatio !== undefined ? { maxCostRatio: opts.maxCostRatio } : {}),
        ...(opts.maxRegressedTasks !== undefined ? { maxRegressedTasks: opts.maxRegressedTasks } : {}),
      };
      const report = await createDoki({ repo: opts.repo, adapters }).regress({ suite: opts.suite, configId: opts.config, select: toSelection(opts), rules });
      if (opts.json) io.out(JSON.stringify(report, null, 2));
      else for (const line of formatReport(report)) io.out(line);
      if (!report.passed) program.error('doki: the config does not meet the regress rules', { exitCode: 1, code: 'doki.regress' });
    });
}
