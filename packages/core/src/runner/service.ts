import type { AgentAdapter, AgentConfig, Run } from '@doki/schema';
import { openLedger } from '../ledger/ledger.ts';
import { runSuite, type RunSuiteOptions } from './runner.ts';

export interface StartRunOptions extends Omit<RunSuiteOptions, 'suite' | 'config' | 'adapter'> {
  suite: string;
  /** Latest version when omitted. */
  suiteVersion?: number;
  configId: string;
  /**
   * Define (or redefine) the config inline. Without it, the config must already be in the ledger.
   * Until `doki.config.ts` exists (#3) this is how configs are created.
   */
  define?: Omit<AgentConfig, 'id'>;
}

/** Resolves suite, config and adapter, then runs the suite and records every run in the ledger. */
export async function startRun(repo: string, adapters: readonly AgentAdapter[], options: StartRunOptions): Promise<Run[]> {
  const ledger = openLedger(repo);
  try {
    const suite = ledger.getSuite(options.suite, options.suiteVersion);
    if (!suite) {
      const which = options.suiteVersion ? `${options.suite}@v${options.suiteVersion}` : options.suite;
      throw new Error(`unknown suite "${which}"; see doki suite list`);
    }
    const config: AgentConfig | undefined = options.define
      ? { ...options.define, id: options.configId }
      : ledger.getConfig(options.configId)?.config;
    if (!config) throw new Error(`unknown config "${options.configId}"; define it with --adapter (and optionally --model)`);
    const adapter = adapters.find((a) => a.id === config.adapter);
    if (!adapter) {
      throw new Error(`no adapter "${config.adapter}"; available: ${adapters.map((a) => a.id).join(', ') || 'none'}`);
    }
    const { suite: _s, suiteVersion: _v, configId: _c, define: _d, ...rest } = options;
    return await runSuite(ledger, { ...rest, suite, config, adapter });
  } finally {
    ledger.close();
  }
}
