import type { AgentAdapter, AgentConfig, ProjectConfig, Run, Suite } from '@doki/schema';
import { loadProjectConfig } from '../config/load.ts';
import { openLedger, type Ledger } from '../ledger/ledger.ts';
import { hashConfig } from '../util/hash.ts';
import { estimateRuns, type EstimateBasis, type RunEstimate } from './estimate.ts';
import { DEFAULT_REPEAT, runSuite, selectTasks, type RunSuiteOptions } from './runner.ts';
import { resolveWorkDir } from '../util/workdir.ts';
import { AUTO_SANDBOX, BUILTIN_SANDBOXES, resolveSandbox, type Sandbox } from '../sandbox/sandbox.ts';

export interface StartRunOptions extends Omit<RunSuiteOptions, 'suite' | 'config' | 'adapter' | 'sandbox'> {
  /** `auto`, a sandbox name or `none`. Default: `doki.config`, else `DEFAULT_SANDBOX`. */
  sandbox?: string;
  suite: string;
  /** Latest version when omitted. */
  suiteVersion?: number;
  configId: string;
  /** Define (or redefine) the config inline, overriding `doki.config` and the ledger. */
  define?: Omit<AgentConfig, 'id'>;
}

const MINUTE = 60_000;

/** The sandbox used when neither the caller nor `doki.config` names one. */
export const DEFAULT_SANDBOX = AUTO_SANDBOX;

/**
 * The suite, config and adapter a run names.
 * The config comes from `define`, else the `agents` of `doki.config`, else the ledger (configs used before).
 */
function resolveTarget(
  ledger: Ledger,
  project: ProjectConfig,
  adapters: readonly AgentAdapter[],
  options: StartRunOptions,
): { suite: Suite; config: AgentConfig; adapter: AgentAdapter } {
  const suite = ledger.getSuite(options.suite, options.suiteVersion);
  if (!suite) {
    const which = options.suiteVersion ? `${options.suite}@v${options.suiteVersion}` : options.suite;
    throw new Error(`unknown suite "${which}"; see doki suite list`);
  }
  const config: AgentConfig | undefined = options.define
    ? { ...options.define, id: options.configId }
    : (project.agents?.find((a) => a.id === options.configId) ?? ledger.getConfig(options.configId)?.config);
  if (!config) {
    throw new Error(
      `unknown config "${options.configId}"; add it to the agents in doki.config.ts or define it with --adapter`,
    );
  }
  const adapter = adapters.find((a) => a.id === config.adapter);
  if (!adapter) {
    throw new Error(`no adapter "${config.adapter}"; available: ${adapters.map((a) => a.id).join(', ') || 'none'}`);
  }
  return { suite, config, adapter };
}

/**
 * What `startRun` with the same options would cost and take, judging by earlier runs of the same tasks in any
 * version of the suite. Starts nothing and records nothing.
 */
export async function estimateRun(repo: string, adapters: readonly AgentAdapter[], options: StartRunOptions): Promise<RunEstimate> {
  const project = (await loadProjectConfig(repo))?.config ?? {};
  const ledger = openLedger(repo);
  try {
    const { suite, config } = resolveTarget(ledger, project, adapters, options);
    const hash = hashConfig(config);
    const basisOf = (run: Run): EstimateBasis => {
      if (run.configId === config.id && run.configHash === hash) return 'same-config';
      return ledger.getConfig(run.configId, run.configHash)?.config.adapter === config.adapter ? 'same-host' : 'other-host';
    };
    return estimateRuns({
      suite: `${suite.name}@v${suite.version}`,
      configId: config.id,
      taskIds: selectTasks(suite, options.taskIds).map((t) => t.id),
      repeat: options.repeat ?? project.repeat ?? DEFAULT_REPEAT,
      checkReference: options.checkReference !== false,
      history: ledger.listRuns({ suite: { name: suite.name } }).map((run) => ({ run, basis: basisOf(run) })),
    });
  } finally {
    ledger.close();
  }
}

/**
 * Resolves suite, config and adapter, then runs the suite and records every run in the ledger.
 * Options left unset fall back to `doki.config` (repeat, setup command, timeouts, work directory).
 */
export async function startRun(
  repo: string,
  adapters: readonly AgentAdapter[],
  options: StartRunOptions,
  sandboxes: readonly Sandbox[] = BUILTIN_SANDBOXES,
): Promise<Run[]> {
  const project = (await loadProjectConfig(repo))?.config ?? {};
  const ledger = openLedger(repo);
  try {
    const { suite, config, adapter } = resolveTarget(ledger, project, adapters, options);
    // Before any run: a sandbox that cannot work here stops everything instead of failing every run.
    const sandbox = await resolveSandbox(options.sandbox ?? project.sandbox ?? DEFAULT_SANDBOX, sandboxes);
    const { suite: _s, suiteVersion: _v, configId: _c, define: _d, sandbox: _b, ...rest } = options;
    const defaults: Partial<RunSuiteOptions> = {
      ...(project.repeat !== undefined ? { repeat: project.repeat } : {}),
      ...(project.setupCommand !== undefined ? { setupCommand: project.setupCommand } : {}),
      ...(project.buildCommand !== undefined ? { buildCommand: project.buildCommand } : {}),
      ...(project.regressionCommand !== undefined ? { regressionCommand: project.regressionCommand } : {}),
      ...(project.timeouts?.agent !== undefined ? { agentTimeoutMs: project.timeouts.agent * MINUTE } : {}),
      ...(project.timeouts?.test !== undefined ? { testTimeoutMs: project.timeouts.test * MINUTE } : {}),
      ...(project.timeouts?.setup !== undefined ? { setupTimeoutMs: project.timeouts.setup * MINUTE } : {}),
      ...(project.workDir !== undefined ? { workDir: resolveWorkDir(repo, project.workDir) } : {}),
    };
    const given = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    return await runSuite(ledger, { ...defaults, ...given, suite, config, adapter, sandbox });
  } finally {
    ledger.close();
  }
}
