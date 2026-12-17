import type { AgentAdapter, AgentConfig, Run } from '@doki/schema';
import { loadProjectConfig } from '../config/load.ts';
import { openLedger } from '../ledger/ledger.ts';
import { runSuite, type RunSuiteOptions } from './runner.ts';

export interface StartRunOptions extends Omit<RunSuiteOptions, 'suite' | 'config' | 'adapter'> {
  suite: string;
  /** Latest version when omitted. */
  suiteVersion?: number;
  configId: string;
  /** Define (or redefine) the config inline, overriding `doki.config` and the ledger. */
  define?: Omit<AgentConfig, 'id'>;
}

const MINUTE = 60_000;

/**
 * Resolves suite, config and adapter, then runs the suite and records every run in the ledger.
 * The config comes from `define`, else the `agents` of `doki.config`, else the ledger (configs used before).
 * Options left unset fall back to `doki.config` (repeat, setup command, timeouts).
 */
export async function startRun(repo: string, adapters: readonly AgentAdapter[], options: StartRunOptions): Promise<Run[]> {
  const project = (await loadProjectConfig(repo))?.config ?? {};
  const ledger = openLedger(repo);
  try {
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
    const { suite: _s, suiteVersion: _v, configId: _c, define: _d, ...rest } = options;
    const defaults: Partial<RunSuiteOptions> = {
      ...(project.repeat !== undefined ? { repeat: project.repeat } : {}),
      ...(project.setupCommand !== undefined ? { setupCommand: project.setupCommand } : {}),
      ...(project.buildCommand !== undefined ? { buildCommand: project.buildCommand } : {}),
      ...(project.regressionCommand !== undefined ? { regressionCommand: project.regressionCommand } : {}),
      ...(project.timeouts?.agent !== undefined ? { agentTimeoutMs: project.timeouts.agent * MINUTE } : {}),
      ...(project.timeouts?.test !== undefined ? { testTimeoutMs: project.timeouts.test * MINUTE } : {}),
      ...(project.timeouts?.setup !== undefined ? { setupTimeoutMs: project.timeouts.setup * MINUTE } : {}),
    };
    const given = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    return await runSuite(ledger, { ...defaults, ...given, suite, config, adapter });
  } finally {
    ledger.close();
  }
}
