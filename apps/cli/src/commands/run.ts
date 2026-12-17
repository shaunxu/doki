import type { Command } from 'commander';
import { createDoki, type RunEvent } from '@doki/core';
import type { Run } from '@doki/schema';
import type { CliContext, CliIO } from '../context.ts';
import { parsePositive } from '../options.ts';

interface RunFlags {
  repo: string;
  suite: string;
  config: string;
  adapter?: string;
  model?: string;
  repeat?: number;
  task?: string[];
  setup?: string;
  timeout?: number;
  testTimeout?: number;
  keepWorktrees?: boolean;
}

/** `name` or `name@v3`. */
export function parseSuiteRef(ref: string): { name: string; version?: number } {
  const match = /^(.+)@v(\d+)$/.exec(ref);
  return match ? { name: match[1]!, version: Number(match[2]) } : { name: ref };
}

function reporter(io: CliIO): (event: RunEvent) => void {
  return (event) => {
    if (event.type === 'suite-start') io.out(`Running ${event.suite} with ${event.configId}: ${event.total} runs`);
    else if (event.type === 'run-start') io.err(`[${event.index + 1}/${event.total}] ${event.taskId} #${event.attempt} (${event.runId})`);
    else if (event.type === 'run-phase') io.err(`        ${event.phase}`);
    else if (event.type === 'run-end') io.out(`[${event.index + 1}/${event.total}] ${describe(event.run)}`);
  };
}

function describe(run: Run): string {
  const tests = run.acceptance
    ? run.acceptance.timedOut
      ? 'tests timed out'
      : run.acceptance.exitCode === 0
        ? 'tests passed'
        : 'tests failed'
    : 'tests not run';
  const seconds = (run.durationMs / 1000).toFixed(1);
  const cost = run.costUsd !== undefined ? `  $${run.costUsd.toFixed(4)}` : '';
  const turns = run.turns !== undefined ? `  ${run.turns} turns` : '';
  return `${run.taskId} #${run.attempt}  ${run.status.padEnd(9)} ${tests.padEnd(15)} ${seconds}s${cost}${turns}${run.error ? `  (${run.error})` : ''}`;
}

export function registerRun(program: Command, { io, adapters }: CliContext): void {
  program
    .command('run')
    .description('Run every task of a suite with one agent config and record the results')
    .option('-C, --repo <path>', 'repository', io.cwd)
    .requiredOption('--suite <name[@vN]>', 'suite to run (latest version unless @vN is given)')
    .requiredOption('--config <id>', 'agent config id from doki.config.ts (or one used before)')
    .option('--adapter <id>', `define the config inline with this host: ${adapters.map((a) => a.id).join(', ')}`)
    .option('--model <model>', 'model for an inline config')
    .option('--repeat <n>', 'attempts per task (default: doki.config, else 3)', parsePositive)
    .option('--task <id...>', 'only run these tasks')
    .option('--setup <cmd>', 'shell command run in each checkout before the agent (default: doki.config)')
    .option('--timeout <minutes>', 'agent time limit per run (default: doki.config, else 30)', parsePositive)
    .option('--test-timeout <minutes>', 'acceptance test time limit (default: doki.config, else 10)', parsePositive)
    .option('--keep-worktrees', 'keep each run\'s worktree in .doki/runs/<id>/worktree')
    .action(async (opts: RunFlags) => {
      if (opts.model && !opts.adapter) program.error('error: --model needs --adapter to define the config', { exitCode: 2 });
      const { name, version } = parseSuiteRef(opts.suite);
      const controller = new AbortController();
      const onSigint = () => controller.abort(new Error('interrupted'));
      process.once('SIGINT', onSigint);
      try {
        const runs = await createDoki({ repo: opts.repo, adapters }).run({
          suite: name,
          ...(version !== undefined ? { suiteVersion: version } : {}),
          configId: opts.config,
          ...(opts.adapter ? { define: { adapter: opts.adapter, ...(opts.model ? { model: opts.model } : {}) } } : {}),
          ...(opts.repeat !== undefined ? { repeat: opts.repeat } : {}),
          ...(opts.task ? { taskIds: opts.task } : {}),
          ...(opts.setup ? { setupCommand: opts.setup } : {}),
          ...(opts.timeout !== undefined ? { agentTimeoutMs: opts.timeout * 60_000 } : {}),
          ...(opts.testTimeout !== undefined ? { testTimeoutMs: opts.testTimeout * 60_000 } : {}),
          keepWorktrees: opts.keepWorktrees ?? false,
          signal: controller.signal,
          onEvent: reporter(io),
        });
        const passed = runs.filter((r) => r.acceptance?.exitCode === 0).length;
        const byStatus = new Map<string, number>();
        for (const r of runs) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);
        io.out('');
        io.out(`${runs.length} runs: ${[...byStatus].map(([s, n]) => `${n} ${s}`).join(', ')}; acceptance tests passed in ${passed}`);
        io.out('Artifacts are in .doki/runs/<run-id>/');
      } finally {
        process.removeListener('SIGINT', onSigint);
      }
    });
}
