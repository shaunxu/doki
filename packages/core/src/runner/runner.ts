import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentAdapter, AgentConfig, AgentOutputSummary, Run, RunEnvironment, RunStatus, Suite, Task } from '@doki/schema';
import { detectAgent } from '../agents/detect.ts';
import { fanOut, type EventSink, type RunEvent } from '../events/events.ts';
import { git } from '../git/git.ts';
import { copyFilesFromCommit, createIsolatedCheckout } from '../git/isolated.ts';
import { existingPaths } from '../git/worktree.ts';
import type { Ledger } from '../ledger/ledger.ts';
import { RUN_ARTIFACTS, newRunId } from '../ledger/paths.ts';
import { runCommand, runShell } from '../util/process.ts';
import { CORE_VERSION } from '../version.ts';

export interface RunSuiteOptions {
  suite: Suite;
  config: AgentConfig;
  adapter: AgentAdapter;
  /** Attempts per task. Default 3. */
  repeat?: number;
  /** Only run these task ids. */
  taskIds?: readonly string[];
  /** Shell command run in each worktree before the agent, e.g. `pnpm install --frozen-lockfile`. */
  setupCommand?: string;
  /** Agent time limit per run. Default 30 minutes. */
  agentTimeoutMs?: number;
  /** Acceptance test time limit. Default 10 minutes. */
  testTimeoutMs?: number;
  /** Setup command time limit. Default 15 minutes. */
  setupTimeoutMs?: number;
  /** Keep each run's working copy in `.doki/runs/<id>/worktree` for inspection instead of deleting it. */
  keepWorktrees?: boolean;
  signal?: AbortSignal;
  onEvent?: EventSink<RunEvent>;
  /** Injectable clock and id source for tests. */
  now?: () => Date;
}

const MINUTE = 60_000;

/** Metrics the adapter read from the agent's output; empty when it cannot parse it. */
async function readReport(adapter: AgentAdapter, traceFile: string): Promise<AgentOutputSummary> {
  if (!adapter.parseOutput) return {};
  try {
    return adapter.parseOutput(await readFile(traceFile, 'utf8')) ?? {};
  } catch {
    // Metrics are best effort: an unparseable trace must not lose the run.
    return {};
  }
}

function metricsOf(summary: AgentOutputSummary): Partial<Run> {
  return {
    ...(summary.tokens ? { tokens: summary.tokens } : {}),
    ...(summary.costUsd !== undefined ? { costUsd: summary.costUsd } : {}),
    ...(summary.turns !== undefined ? { turns: summary.turns } : {}),
    ...(summary.toolCalls !== undefined ? { toolCalls: summary.toolCalls } : {}),
    ...(summary.error !== undefined ? { error: summary.error } : {}),
  };
}

/** Versions recorded with every run. */
export async function runEnvironment(adapter: AgentAdapter): Promise<RunEnvironment> {
  const detection = await detectAgent(adapter);
  return {
    doki: CORE_VERSION,
    ...(detection.version ? { hostVersion: detection.version } : {}),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
  };
}

/**
 * Runs every task of a suite with one config, `repeat` times each, sequentially.
 * Each run gets a fresh, isolated repository at the task's base commit (no later history,
 * so the agent cannot look up the answer); the acceptance tests are dropped in only after
 * the agent has finished. A failing run never stops the others; an aborted run is discarded.
 */
export async function runSuite(ledger: Ledger, options: RunSuiteOptions): Promise<Run[]> {
  const repeat = options.repeat ?? 3;
  if (!Number.isInteger(repeat) || repeat < 1) throw new RangeError(`repeat must be a positive integer, got ${repeat}`);
  if (options.config.adapter !== options.adapter.id) {
    throw new Error(`config "${options.config.id}" uses adapter "${options.config.adapter}", not "${options.adapter.id}"`);
  }
  const tasks = options.taskIds
    ? options.suite.tasks.filter((t) => options.taskIds!.includes(t.id))
    : [...options.suite.tasks];
  const missing = options.taskIds?.filter((id) => !tasks.some((t) => t.id === id)) ?? [];
  if (missing.length > 0) throw new Error(`unknown task id(s) in ${options.suite.name}@v${options.suite.version}: ${missing.join(', ')}`);

  // Fail fast on a config the host cannot run (e.g. an unknown param) instead of erroring every run.
  options.adapter.buildInvocation({ prompt: '', cwd: ledger.repo, config: options.config });

  const emit = fanOut(options.onEvent);
  const configHash = ledger.saveConfig(options.config);
  const env = await runEnvironment(options.adapter);
  const total = tasks.length * repeat;
  emit({ type: 'suite-start', suite: `${options.suite.name}@v${options.suite.version}`, configId: options.config.id, total });

  const runs: Run[] = [];
  let index = 0;
  for (const task of tasks) {
    for (let attempt = 1; attempt <= repeat; attempt++) {
      options.signal?.throwIfAborted();
      const run = await runOnce(ledger, task, attempt, { ...options, configHash, env, emit, index, total });
      ledger.saveRun(run);
      runs.push(run);
      emit({ type: 'run-end', run, index, total });
      index++;
      options.signal?.throwIfAborted();
    }
  }
  emit({ type: 'suite-end', runs });
  return runs;
}

interface RunContext extends RunSuiteOptions {
  configHash: string;
  env: RunEnvironment;
  emit: EventSink<RunEvent>;
  index: number;
  total: number;
}

async function runOnce(ledger: Ledger, task: Task, attempt: number, ctx: RunContext): Promise<Run> {
  const now = ctx.now ?? (() => new Date());
  const startedAt = now();
  const runId = newRunId(startedAt);
  const dir = await ledger.createRunDir(runId);
  const artifact = (name: string) => join(dir, name);
  const started = performance.now();
  const signal = ctx.signal ? { signal: ctx.signal } : {};
  ctx.emit({ type: 'run-start', runId, taskId: task.id, attempt, index: ctx.index, total: ctx.total });

  const base = {
    id: runId,
    taskId: task.id,
    suite: { name: ctx.suite.name, version: ctx.suite.version },
    configId: ctx.config.id,
    configHash: ctx.configHash,
    attempt,
    startedAt: startedAt.toISOString(),
    artifacts: { diff: RUN_ARTIFACTS.diff, trace: RUN_ARTIFACTS.trace } as Run['artifacts'],
    env: ctx.env,
  };
  const finish = (status: RunStatus, extra: Partial<Run> = {}): Run => ({
    ...base,
    status,
    durationMs: Math.round(performance.now() - started),
    ...extra,
  });

  await writeFile(artifact(RUN_ARTIFACTS.diff), '');
  await writeFile(artifact(RUN_ARTIFACTS.trace), '');
  ctx.emit({ type: 'run-phase', runId, phase: 'checkout' });
  let worktree;
  try {
    // Kept working copies live next to the run's artifacts so the whole scene stays together.
    worktree = await createIsolatedCheckout(ledger.repo, task.baseCommit, ctx.keepWorktrees ? artifact('worktree') : undefined);
  } catch (error) {
    return finish('error', { error: `cannot check out ${task.baseCommit}: ${(error as Error).message}` });
  }

  try {
    if (ctx.setupCommand) {
      ctx.emit({ type: 'run-phase', runId, phase: 'setup' });
      const setup = await runShell(ctx.setupCommand, {
        cwd: worktree.path,
        timeoutMs: ctx.setupTimeoutMs ?? 15 * MINUTE,
        outputFile: artifact('setup.log'),
        ...signal,
      });
      ctx.signal?.throwIfAborted();
      if (setup.exitCode !== 0) {
        return finish('error', { error: `setup command ${setup.timedOut ? 'timed out' : `exited with ${setup.exitCode}`}` });
      }
    }

    ctx.emit({ type: 'run-phase', runId, phase: 'agent' });
    const invocation = ctx.adapter.buildInvocation({ prompt: task.prompt, cwd: worktree.path, config: ctx.config });
    let status: RunStatus;
    let exitCode: number | undefined;
    try {
      const agent = await runCommand(invocation.command, invocation.args, {
        cwd: worktree.path,
        timeoutMs: ctx.agentTimeoutMs ?? 30 * MINUTE,
        outputFile: artifact(RUN_ARTIFACTS.trace),
        ...signal,
      });
      ctx.signal?.throwIfAborted();
      status = agent.timedOut ? 'timeout' : agent.exitCode === 0 ? 'completed' : 'failed';
      if (agent.exitCode !== null) exitCode = agent.exitCode;
    } catch (error) {
      if (ctx.signal?.aborted) throw error;
      return finish('error', { error: `cannot start ${invocation.command}: ${(error as Error).message}` });
    }
    const reported = await readReport(ctx.adapter, artifact(RUN_ARTIFACTS.trace));
    // A host can exit 0 yet report failure (e.g. it hit its turn limit).
    if (reported.error !== undefined && status === 'completed') status = 'failed';

    // The agent's changes, before the acceptance tests are added.
    await git(worktree.path, ['add', '-A']);
    const diff = await git(worktree.path, ['diff', '--cached', '--binary', task.baseCommit]);
    await writeFile(artifact(RUN_ARTIFACTS.diff), diff ? `${diff}\n` : '');

    ctx.emit({ type: 'run-phase', runId, phase: 'tests' });
    const testFiles = await existingPaths(ledger.repo, task.referenceCommit, task.testFiles);
    await copyFilesFromCommit(ledger.repo, task.referenceCommit, testFiles, worktree.path);
    const tests = await runShell(task.testCommand, {
      cwd: worktree.path,
      timeoutMs: ctx.testTimeoutMs ?? 10 * MINUTE,
      outputFile: artifact(RUN_ARTIFACTS.testLog),
      ...signal,
    });
    ctx.signal?.throwIfAborted();

    return finish(status, {
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...metricsOf(reported),
      acceptance: { exitCode: tests.exitCode, timedOut: tests.timedOut, durationMs: tests.durationMs },
      artifacts: { ...base.artifacts, testLog: RUN_ARTIFACTS.testLog },
    });
  } catch (error) {
    if (ctx.signal?.aborted) {
      // Aborted runs are not recorded, so their artifacts go too.
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
    return finish('error', { error: (error as Error).message });
  } finally {
    if (!ctx.keepWorktrees) await worktree.remove();
  }
}
