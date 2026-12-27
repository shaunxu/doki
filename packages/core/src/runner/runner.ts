import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROUND_PATTERN } from '@doki/schema';
import type { AgentAdapter, AgentConfig, AgentOutputSummary, ReferenceCheck, Run, Verdict, RunEnvironment, RunStatus, Suite, Task } from '@doki/schema';
import { detectAgent } from '../agents/detect.ts';
import { fanOut, type EventSink, type RunEvent } from '../events/events.ts';
import { git } from '../git/git.ts';
import { copyFilesFromCommit, createIsolatedCheckout } from '../git/isolated.ts';
import { existingPaths } from '../git/worktree.ts';
import { judgeRun } from '../judge/judge.ts';
import { parseTestCounts } from '../judge/test-counts.ts';
import { findCheatingSigns, secretsOf } from '../judge/cheating.ts';
import type { Ledger } from '../ledger/ledger.ts';
import { RUN_ARTIFACTS, newRunId } from '../ledger/paths.ts';
import { taskPrompt } from '../suite/prompt.ts';
import { runCommand, runShell } from '../util/process.ts';
import { agentEnvironment } from './agent-env.ts';
import { NO_SANDBOX, noSandbox, type Sandbox, type WrappedCommand } from '../sandbox/sandbox.ts';
import { sandboxEnvironment } from '../sandbox/env.ts';
import { preparePrivateHome } from '../sandbox/home.ts';
import { toolchainPaths } from '../sandbox/toolchain.ts';
import { homedir } from 'node:os';
import { CORE_VERSION } from '../version.ts';

export interface RunSuiteOptions {
  suite: Suite;
  config: AgentConfig;
  adapter: AgentAdapter;
  /** Attempts per task. Default `DEFAULT_REPEAT`. */
  repeat?: number;
  /** Records the runs under this round (see `Run.round`). */
  round?: string;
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
  /** How long a host that signalled the agent is done may keep running before doki stops it. Default 10 s. */
  stopGraceMs?: number;
  /** Shell command that builds the project, run after the agent (and on the reference). */
  buildCommand?: string;
  /** Shell command that runs the project's existing tests, run after the agent (and on the reference). */
  regressionCommand?: string;
  /**
   * Check once per task that the reference solution passes the same checks here before running the agent.
   * Tasks whose reference fails are skipped and judged void. Default true.
   */
  checkReference?: boolean;
  /** Keep each run's working copy in `.doki/runs/<id>/worktree` for inspection instead of deleting it. */
  keepWorktrees?: boolean;
  /** Where the agent runs. Default: directly on this machine (`noSandbox`). */
  sandbox?: Sandbox;
  /** The home directory host files (login, settings) are copied from into a sandbox. Default: the user's. */
  userHome?: string;
  /** Where each run's working copy and private home go. Default: the system temp directory. */
  workDir?: string;
  signal?: AbortSignal;
  onEvent?: EventSink<RunEvent>;
  /** Injectable clock and id source for tests. */
  now?: () => Date;
}

const MINUTE = 60_000;

/** Attempts per task when neither the caller nor `doki.config` says. */
export const DEFAULT_REPEAT = 3;

/** The tasks to run: all, or the given ids. Throws on an id the suite does not have. */
export function selectTasks(suite: Suite, taskIds: readonly string[] | undefined): Task[] {
  if (!taskIds) return [...suite.tasks];
  const missing = taskIds.filter((id) => !suite.tasks.some((t) => t.id === id));
  if (missing.length > 0) throw new Error(`unknown task id(s) in ${suite.name}@v${suite.version}: ${missing.join(', ')}`);
  return suite.tasks.filter((t) => taskIds.includes(t.id));
}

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

/** Signs of cheating in the agent's output; undefined when the check itself fails, so the run is not lost. */
async function detectCheating(repo: string, baseCommit: string, checkout: string, traceFile: string): Promise<Run['cheating']> {
  try {
    return findCheatingSigns(await readFile(traceFile, 'utf8'), await secretsOf(repo, baseCommit, checkout));
  } catch {
    return undefined;
  }
}

function reportedMetrics(summary: AgentOutputSummary): Partial<Run> {
  return {
    ...(summary.tokens ? { tokens: summary.tokens } : {}),
    ...(summary.costUsd !== undefined ? { costUsd: summary.costUsd } : {}),
    ...(summary.turns !== undefined ? { turns: summary.turns } : {}),
    ...(summary.toolCalls !== undefined ? { toolCalls: summary.toolCalls } : {}),
    ...(summary.error !== undefined ? { error: summary.error } : {}),
  };
}

/** Versions recorded with every run. */
export async function runEnvironment(adapter: AgentAdapter, sandbox: Sandbox = noSandbox): Promise<RunEnvironment> {
  const detection = await detectAgent(adapter);
  return {
    doki: CORE_VERSION,
    ...(detection.version ? { hostVersion: detection.version } : {}),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    sandbox: sandbox.kind,
  };
}

/**
 * Runs every task of a suite with one config, `repeat` times each, sequentially.
 * Each run gets a fresh, isolated repository at the task's base commit (no later history,
 * so the agent cannot look up the answer); the acceptance tests are dropped in only after
 * the agent has finished. A failing run never stops the others; an aborted run is discarded.
 */
export async function runSuite(ledger: Ledger, options: RunSuiteOptions): Promise<Run[]> {
  const repeat = options.repeat ?? DEFAULT_REPEAT;
  if (!Number.isInteger(repeat) || repeat < 1) throw new RangeError(`repeat must be a positive integer, got ${repeat}`);
  // Checked here, not when the first run is saved: by then an agent run has been paid for.
  if (options.round !== undefined && !ROUND_PATTERN.test(options.round)) {
    throw new Error(`invalid round name "${options.round}"; use letters, digits, ".", "_" and "-", without ".."`);
  }
  if (options.config.adapter !== options.adapter.id) {
    throw new Error(`config "${options.config.id}" uses adapter "${options.config.adapter}", not "${options.adapter.id}"`);
  }
  const tasks = selectTasks(options.suite, options.taskIds);

  // Fail fast on a config the host cannot run (e.g. an unknown param) instead of erroring every run.
  options.adapter.buildInvocation({ prompt: '', cwd: ledger.repo, config: options.config });

  const emit = fanOut(options.onEvent);
  const configHash = ledger.saveConfig(options.config);
  const sandbox = options.sandbox ?? noSandbox;
  const env = await runEnvironment(options.adapter, sandbox);
  const total = tasks.length * repeat;
  emit({
    type: 'suite-start',
    suite: `${options.suite.name}@v${options.suite.version}`,
    configId: options.config.id,
    total,
    sandbox: sandbox.kind,
    ...(options.round !== undefined ? { round: options.round } : {}),
  });

  const runs: Run[] = [];
  const verdicts: Verdict[] = [];
  let index = 0;
  for (const task of tasks) {
    let reference: ReferenceOutcome | undefined;
    if (options.checkReference !== false) {
      emit({ type: 'reference-start', taskId: task.id });
      reference = await checkReference(ledger.repo, task, options);
      emit({ type: 'reference-end', taskId: task.id, reference: reference.check });
    }
    for (let attempt = 1; attempt <= repeat; attempt++) {
      options.signal?.throwIfAborted();
      const run = await runOnce(ledger, task, attempt, { ...options, configHash, env, emit, index, total, reference });
      ledger.saveRun(run);
      const verdict = judgeRun(run);
      ledger.saveVerdict(verdict);
      runs.push(run);
      verdicts.push(verdict);
      emit({ type: 'run-end', run, verdict, index, total });
      index++;
      options.signal?.throwIfAborted();
    }
  }
  emit({ type: 'suite-end', runs, verdicts });
  return runs;
}

interface ReferenceOutcome {
  check: ReferenceCheck;
  log: string;
}

const LOG_LIMIT = 256 * 1024;
/** Section name in the reference log; `referenceAcceptanceOutput` finds the section by it. */
const ACCEPTANCE_STEP = 'acceptance tests';

/** Runs setup, acceptance tests, build and regression on the reference commit in a throwaway checkout. */
async function checkReference(repo: string, task: Task, options: RunSuiteOptions): Promise<ReferenceOutcome> {
  const signal = options.signal ? { signal: options.signal } : {};
  const log: string[] = [];
  let acceptanceOutput = '';
  const step = async (name: string, command: string, timeoutMs: number, cwd: string): Promise<boolean> => {
    const result = await runShell(command, { cwd, timeoutMs, maxOutput: LOG_LIMIT, ...signal });
    options.signal?.throwIfAborted();
    const ended = result.timedOut ? 'timed out' : `exit ${result.exitCode}`;
    log.push(`== ${name}: ${command} (${ended})`, result.output.trimEnd(), '');
    if (name === ACCEPTANCE_STEP) acceptanceOutput = result.output;
    return !result.timedOut && result.exitCode === 0;
  };
  let checkout;
  try {
    checkout = await createIsolatedCheckout(repo, task.referenceCommit, undefined, options.workDir);
  } catch (error) {
    return { check: { acceptance: false }, log: `cannot check out ${task.referenceCommit}: ${(error as Error).message}\n` };
  }
  try {
    if (options.setupCommand && !(await step('setup', options.setupCommand, options.setupTimeoutMs ?? 15 * MINUTE, checkout.path))) {
      return { check: { acceptance: false }, log: log.join('\n') };
    }
    const testTimeout = options.testTimeoutMs ?? 10 * MINUTE;
    const check: ReferenceCheck = { acceptance: await step(ACCEPTANCE_STEP, task.testCommand, testTimeout, checkout.path) };
    const cases = parseTestCounts(acceptanceOutput);
    if (cases) check.acceptanceCases = cases.total;
    if (options.buildCommand) check.build = await step('build', options.buildCommand, testTimeout, checkout.path);
    if (options.regressionCommand) check.regression = await step('regression', options.regressionCommand, testTimeout, checkout.path);
    return { check, log: log.join('\n') };
  } finally {
    await checkout.remove();
  }
}

const casesOf = (output: string) => {
  const cases = parseTestCounts(output);
  return cases ? { cases } : {};
};

interface RunContext extends RunSuiteOptions {
  reference: ReferenceOutcome | undefined;
  configHash: string;
  env: RunEnvironment;
  emit: EventSink<RunEvent>;
  index: number;
  total: number;
}

interface PreparedAgent {
  /** The host command, for error messages. */
  name: string;
  command: WrappedCommand;
  /** Cleans up after the agent: its private home, if any. */
  finish(): Promise<void>;
}

/**
 * The agent process for one run. Without a sandbox it runs in the checkout with doki's environment, minus
 * anything naming the source repository. In a sandbox it gets a private home holding only the files its host
 * declared, a minimal environment, and read-only access to the toolchain.
 */
async function prepareAgent(repo: string, task: Task, checkout: string, ctx: RunContext): Promise<PreparedAgent> {
  const sandbox = ctx.sandbox ?? noSandbox;
  const prompt = taskPrompt(task);
  if (sandbox.kind === NO_SANDBOX) {
    const invocation = ctx.adapter.buildInvocation({ prompt, cwd: checkout, config: ctx.config });
    const env = { ...(await agentEnvironment(process.env, repo, checkout)), ...invocation.env };
    return {
      name: invocation.command,
      command: { command: invocation.command, args: invocation.args, cwd: checkout, env },
      finish: async () => {},
    };
  }
  const userHome = ctx.userHome ?? homedir();
  const home = await preparePrivateHome(ctx.adapter.sandbox, userHome, ctx.workDir);
  try {
    const workdir = sandbox.workdir(checkout);
    const homePath = sandbox.homePath?.(home.dir, userHome) ?? userHome;
    const invocation = ctx.adapter.buildInvocation({ prompt, cwd: workdir, config: ctx.config });
    const allow = ctx.adapter.sandbox?.env ?? [];
    const env = { ...(await sandboxEnvironment(process.env, { repo, checkout, workdir, home: homePath, allow })), ...invocation.env };
    const corepackHome = env.COREPACK_HOME ?? join(userHome, '.cache', 'node', 'corepack');
    const readOnly = await toolchainPaths({ path: env.PATH, binary: invocation.command, home: userHome, corepackHome });
    // Corepack looks under HOME; when the home moved, point it at the user's downloads (exposed read-only above).
    if (homePath !== userHome && !env.COREPACK_HOME && readOnly.includes(corepackHome)) env.COREPACK_HOME = corepackHome;
    const command = sandbox.wrap(invocation, { checkout, home: { source: home.dir, target: homePath }, tmp: home.tmp, readOnly, env });
    return { name: invocation.command, command, finish: () => home.finish() };
  } catch (error) {
    await home.finish();
    throw error;
  }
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
    ...(ctx.round !== undefined ? { round: ctx.round } : {}),
    startedAt: startedAt.toISOString(),
    artifacts: { diff: RUN_ARTIFACTS.diff, trace: RUN_ARTIFACTS.trace } as Run['artifacts'],
    env: ctx.env,
  };
  if (ctx.reference) {
    await writeFile(artifact(RUN_ARTIFACTS.referenceLog), ctx.reference.log);
    base.artifacts.referenceLog = RUN_ARTIFACTS.referenceLog;
  }
  const finish = (status: RunStatus, extra: Partial<Run> = {}): Run => ({
    ...base,
    ...(ctx.reference ? { reference: ctx.reference.check } : {}),
    status,
    durationMs: Math.round(performance.now() - started),
    ...extra,
  });

  await writeFile(artifact(RUN_ARTIFACTS.diff), '');
  await writeFile(artifact(RUN_ARTIFACTS.trace), '');
  if (ctx.reference && !ctx.reference.check.acceptance) {
    // Not the agent's fault and not worth paying for: the task cannot be scored here.
    return finish('error', { error: 'the reference solution fails its acceptance tests here (environment problem); skipped' });
  }
  ctx.emit({ type: 'run-phase', runId, phase: 'checkout' });
  let worktree;
  try {
    // Kept working copies live next to the run's artifacts so the whole scene stays together.
    worktree = await createIsolatedCheckout(ledger.repo, task.baseCommit, ctx.keepWorktrees ? artifact('worktree') : undefined, ctx.workDir);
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
    let prepared: PreparedAgent;
    try {
      prepared = await prepareAgent(ledger.repo, task, worktree.path, ctx);
    } catch (error) {
      return finish('error', { error: `cannot prepare the ${ctx.sandbox?.kind ?? 'agent'} sandbox: ${(error as Error).message}` });
    }
    let status: RunStatus;
    let exitCode: number | undefined;
    let agentDurationMs: number | undefined;
    let stoppedWaiting = false;
    const isDoneLine = ctx.adapter.isDoneLine?.bind(ctx.adapter);
    try {
      const agent = await runCommand(prepared.command.command, prepared.command.args, {
        cwd: prepared.command.cwd,
        // Only the agent: setup and test commands keep doki's environment.
        baseEnv: prepared.command.env,
        timeoutMs: ctx.agentTimeoutMs ?? 30 * MINUTE,
        outputFile: artifact(RUN_ARTIFACTS.trace),
        ...(isDoneLine ? { stopWhen: isDoneLine } : {}),
        ...(ctx.stopGraceMs !== undefined ? { stopGraceMs: ctx.stopGraceMs } : {}),
        ...signal,
      });
      ctx.signal?.throwIfAborted();
      // A host stopped while it only waited on leftovers finished its work: judge it like a clean exit.
      stoppedWaiting = agent.stopped;
      status = agent.timedOut ? 'timeout' : agent.stopped || agent.exitCode === 0 ? 'completed' : 'failed';
      agentDurationMs = agent.stopped && agent.doneAtMs !== undefined ? agent.doneAtMs : agent.durationMs;
      if (agent.exitCode !== null) exitCode = agent.exitCode;
    } catch (error) {
      if (ctx.signal?.aborted) throw error;
      return finish('error', { error: `cannot start ${prepared.name}: ${(error as Error).message}` });
    } finally {
      await prepared.finish();
    }
    const reported = await readReport(ctx.adapter, artifact(RUN_ARTIFACTS.trace));
    const cheating = await detectCheating(ledger.repo, task.baseCommit, worktree.path, artifact(RUN_ARTIFACTS.trace));
    // A host can exit 0 yet report failure (e.g. it hit its turn limit).
    if (reported.error !== undefined && status === 'completed') status = 'failed';

    // The agent's changes, before the acceptance tests are added.
    await git(worktree.path, ['add', '-A']);
    const diff = await git(worktree.path, ['diff', '--cached', '--binary', task.baseCommit]);
    await writeFile(artifact(RUN_ARTIFACTS.diff), diff ? `${diff}\n` : '');

    ctx.emit({ type: 'run-phase', runId, phase: 'tests' });
    // Tests and the data they read, as of the reference commit; any edits the agent made to them are overwritten.
    const testFiles = await existingPaths(ledger.repo, task.referenceCommit, [...task.testFiles, ...(task.supportFiles ?? [])]);
    await copyFilesFromCommit(ledger.repo, task.referenceCommit, testFiles, worktree.path);
    const tests = await runShell(task.testCommand, {
      cwd: worktree.path,
      timeoutMs: ctx.testTimeoutMs ?? 10 * MINUTE,
      outputFile: artifact(RUN_ARTIFACTS.testLog),
      ...signal,
    });
    ctx.signal?.throwIfAborted();
    const artifacts: Run['artifacts'] = { ...base.artifacts, testLog: RUN_ARTIFACTS.testLog };

    const check = async (phase: 'build' | 'regression', command: string | undefined, log: 'buildLog' | 'regressionLog') => {
      if (!command) return undefined;
      ctx.emit({ type: 'run-phase', runId, phase });
      const result = await runShell(command, {
        cwd: worktree.path,
        timeoutMs: ctx.testTimeoutMs ?? 10 * MINUTE,
        outputFile: artifact(RUN_ARTIFACTS[log]),
        ...signal,
      });
      ctx.signal?.throwIfAborted();
      artifacts[log] = RUN_ARTIFACTS[log];
      return { exitCode: result.exitCode, timedOut: result.timedOut, durationMs: result.durationMs };
    };
    const build = await check('build', ctx.buildCommand, 'buildLog');
    const regression = await check('regression', ctx.regressionCommand, 'regressionLog');

    return finish(status, {
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(agentDurationMs !== undefined ? { agentDurationMs } : {}),
      ...(stoppedWaiting ? { stoppedWaiting } : {}),
      ...reportedMetrics(reported),
      ...(cheating ? { cheating } : {}),
      acceptance: { exitCode: tests.exitCode, timedOut: tests.timedOut, durationMs: tests.durationMs, ...casesOf(tests.output) },
      ...(build ? { build } : {}),
      ...(regression ? { regression } : {}),
      artifacts,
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
