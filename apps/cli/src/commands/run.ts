import type { Command } from 'commander';
import { createDoki, type RunEstimate, type RunEvent, type StartRunOptions } from '@doki/core';
import type { CheatingSignKind, Run, Verdict } from '@doki/schema';
import type { CliContext, CliIO } from '../context.ts';
import { dollars, formatEstimate } from '../format.ts';
import { parseDollars, parsePositive, parseRound } from '../options.ts';

interface RunFlags {
  repo: string;
  suite: string;
  config: string;
  adapter?: string;
  model?: string;
  repeat?: number;
  round?: string;
  task?: string[];
  setup?: string;
  timeout?: number;
  testTimeout?: number;
  keepWorktrees?: boolean;
  build?: string;
  regression?: string;
  referenceCheck: boolean;
  sandbox?: string;
  maxCost?: number;
  yes?: boolean;
}

/** `name` or `name@v3`. */
export function parseSuiteRef(ref: string): { name: string; version?: number } {
  const match = /^(.+)@v(\d+)$/.exec(ref);
  return match ? { name: match[1]!, version: Number(match[2]) } : { name: ref };
}

export const NO_SANDBOX_WARNING =
  '! agents run without a sandbox: they can read any file on this machine, including the source repository and your credentials (see --sandbox)';

function reporter(io: CliIO): (event: RunEvent) => void {
  return (event) => {
    if (event.type === 'suite-start') {
      io.out(`Running ${event.suite} with ${event.configId}: ${event.total} runs${event.round !== undefined ? ` (round ${event.round})` : ''}`);
      if (event.sandbox === 'none') io.out(NO_SANDBOX_WARNING);
      else io.out(`Agents run in the ${event.sandbox} sandbox`);
    }
    else if (event.type === 'reference-start') io.err(`checking the reference solution of ${event.taskId}`);
    else if (event.type === 'reference-end' && !event.reference.acceptance) {
      io.out(`! ${event.taskId}: the reference solution fails its tests here; its runs are skipped and not scored`);
    }
    else if (event.type === 'run-start') io.err(`[${event.index + 1}/${event.total}] ${event.taskId} #${event.attempt} (${event.runId})`);
    else if (event.type === 'run-phase') io.err(`        ${event.phase}`);
    else if (event.type === 'run-end') {
      io.out(`[${event.index + 1}/${event.total}] ${describe(event.run, event.verdict)}`);
      for (const line of describeCheating(event.run)) io.out(line);
    }
  };
}

const CHEATING_LABELS: Record<CheatingSignKind, string> = {
  'source-repo': 'read the source repository',
  'later-commit': 'named a commit outside its history',
};

/** Indented evidence lines for a run whose agent reached for the answer. */
export function describeCheating(run: Run): string[] {
  return (run.cheating ?? []).map((sign) => `        cheating: ${CHEATING_LABELS[sign.kind]} (${sign.match}): ...${sign.excerpt}...`);
}

export function describeVerdict(verdict: Verdict): string {
  return verdict.outcome === 'failed' ? `failed (${verdict.failures.join(', ')})` : verdict.outcome;
}

function describe(run: Run, verdict: Verdict): string {
  const seconds = (run.durationMs / 1000).toFixed(1);
  const cost = run.costUsd !== undefined ? `  $${run.costUsd.toFixed(4)}` : '';
  const turns = run.turns !== undefined ? `  ${run.turns} turns` : '';
  return `${run.taskId} #${run.attempt}  ${describeVerdict(verdict)}  ${seconds}s${cost}${turns}${run.error ? `  (${run.error})` : ''}`;
}

export function summarize(total: number, verdicts: readonly Verdict[]): string {
  const count = (outcome: Verdict['outcome']) => verdicts.filter((v) => v.outcome === outcome).length;
  const scored = count('passed') + count('failed');
  const rate = scored > 0 ? ` (${Math.round((count('passed') / scored) * 100)}% of scored runs)` : '';
  const voids = count('void') > 0 ? `, ${count('void')} void` : '';
  return `${total} runs: ${count('passed')} passed, ${count('failed')} failed${voids}${rate}`;
}

/** Why the estimate is not within the limit; undefined when it is. */
function overLimit({ costUsd }: RunEstimate, maxCost: number): string | undefined {
  if (costUsd === undefined) return `cannot tell whether this stays within --max-cost ${dollars(maxCost)}: no earlier run of these tasks reported a cost`;
  return costUsd > maxCost ? `the estimated cost ${dollars(costUsd)} is over --max-cost ${dollars(maxCost)}` : undefined;
}

export function registerRun(program: Command, { io, adapters, sandboxes }: CliContext): void {
  program
    .command('run')
    .description('Run every task of a suite with one agent config and record the results')
    .option('-C, --repo <path>', 'repository', io.cwd)
    .requiredOption('--suite <name[@vN]>', 'suite to run (latest version unless @vN is given)')
    .requiredOption('--config <id>', 'agent config id from doki.config.ts (or one used before)')
    .option('--adapter <id>', `define the config inline with this host: ${adapters.map((a) => a.id).join(', ')}`)
    .option('--model <model>', 'model for an inline config')
    .option('--repeat <n>', 'attempts per task (default: doki.config, else 3)', parsePositive)
    .option('--round <name>', 'record the runs under this round; use the same name for other configs or to finish an interrupted round', parseRound)
    .option('--task <id...>', 'only run these tasks')
    .option('--setup <cmd>', 'shell command run in each checkout before the agent (default: doki.config)')
    .option('--timeout <minutes>', 'agent time limit per run (default: doki.config, else 30)', parsePositive)
    .option('--test-timeout <minutes>', 'acceptance test time limit (default: doki.config, else 10)', parsePositive)
    .option('--build <cmd>', 'build command run after the agent; a failing build fails the run (default: doki.config)')
    .option('--regression <cmd>', "command running the project's existing tests after the agent (default: doki.config)")
    .option('--no-reference-check', 'skip checking that each reference solution still passes here')
    .option('--keep-worktrees', 'keep each run\'s worktree in .doki/runs/<id>/worktree')
    .option('--sandbox <name>', 'where agents run: auto, a sandbox name (see doki doctor) or none (default: doki.config, else auto)')
    .option('--max-cost <usd>', 'do not start when the estimated cost is higher, or not known', parseDollars)
    .option('-y, --yes', 'start without asking')
    .action(async (opts: RunFlags) => {
      if (opts.model && !opts.adapter) program.error('error: --model needs --adapter to define the config', { exitCode: 2 });
      const { name, version } = parseSuiteRef(opts.suite);
      const doki = createDoki({ repo: opts.repo, adapters, ...(sandboxes ? { sandboxes } : {}) });
      const options: StartRunOptions = {
        suite: name,
        ...(version !== undefined ? { suiteVersion: version } : {}),
        configId: opts.config,
        ...(opts.adapter ? { define: { adapter: opts.adapter, ...(opts.model ? { model: opts.model } : {}) } } : {}),
        ...(opts.repeat !== undefined ? { repeat: opts.repeat } : {}),
        ...(opts.round !== undefined ? { round: opts.round } : {}),
        ...(opts.task ? { taskIds: opts.task } : {}),
        ...(opts.setup ? { setupCommand: opts.setup } : {}),
        ...(opts.timeout !== undefined ? { agentTimeoutMs: opts.timeout * 60_000 } : {}),
        ...(opts.testTimeout !== undefined ? { testTimeoutMs: opts.testTimeout * 60_000 } : {}),
        keepWorktrees: opts.keepWorktrees ?? false,
        ...(opts.build ? { buildCommand: opts.build } : {}),
        ...(opts.regression ? { regressionCommand: opts.regression } : {}),
        checkReference: opts.referenceCheck,
        ...(opts.sandbox ? { sandbox: opts.sandbox } : {}),
      };
      const estimate = await doki.estimateRun(options);
      for (const line of formatEstimate(estimate)) io.out(line);
      const problem = opts.maxCost !== undefined ? overLimit(estimate, opts.maxCost) : undefined;
      if (problem) program.error(`doki: ${problem}; nothing was started`, { exitCode: 1, code: 'doki.maxCost' });
      if (!opts.yes && io.confirm && !(await io.confirm('Start?'))) {
        program.error('doki: nothing was started', { exitCode: 1, code: 'doki.declined' });
      }
      const controller = new AbortController();
      const onSigint = () => controller.abort(new Error('interrupted'));
      process.once('SIGINT', onSigint);
      const report = reporter(io);
      const verdicts: Verdict[] = [];
      try {
        const runs = await doki.run({
          ...options,
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'run-end') verdicts.push(event.verdict);
            report(event);
          },
        });
        io.out('');
        io.out(summarize(runs.length, verdicts));
        io.out('Artifacts are in .doki/runs/<run-id>/');
      } finally {
        process.removeListener('SIGINT', onSigint);
      }
    });
}
