/** A named agent configuration under evaluation: host × model × parameters. */
export interface AgentConfig {
  id: string;
  /** Adapter id, e.g. "claude-code". */
  adapter: string;
  model?: string;
}

export interface AgentRunInput {
  prompt: string;
  cwd: string;
  config: AgentConfig;
}

/** A process to spawn. Adapters describe it; @doki/core executes it. */
export interface AgentInvocation {
  command: string;
  args: string[];
  cwd: string;
}

/**
 * Describes how to drive one agent host in headless mode.
 * Adapters are pure: they never spawn processes themselves.
 */
export interface AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  /** Executable name, also used for `<binary> --version` detection. */
  readonly binary: string;
  buildInvocation(input: AgentRunInput): AgentInvocation;
}
