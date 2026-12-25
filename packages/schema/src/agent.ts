import {
  anyOf,
  array,
  boolean,
  number,
  object,
  oneOf,
  optional,
  record,
  sha256,
  string,
  validator,
} from './validate.ts';
import type { TokenUsage } from './run.ts';

export const CONFIG_FILE_KINDS = ['rules', 'skill'] as const;
export type ConfigFileKind = (typeof CONFIG_FILE_KINDS)[number];

/** A rules file or skill that shapes the agent's behaviour, pinned by content hash. */
export interface ConfigFile {
  kind: ConfigFileKind;
  /** Path relative to the repository root, e.g. "CLAUDE.md". */
  path: string;
  /** SHA-256 of the file content, lowercase hex. Computed by core. */
  sha256: string;
}

export type ConfigParamValue = string | number | boolean;

/** A named agent configuration under evaluation: host × model × rules/skills × parameters. */
export interface AgentConfig {
  id: string;
  /** Adapter id, e.g. "claude-code". */
  adapter: string;
  model?: string;
  /** Host-specific knobs, e.g. `{ effort: "high" }`. Adapters decide how to apply them. */
  params?: Record<string, ConfigParamValue>;
  files?: ConfigFile[];
}

export const CONFIG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const validateAgentConfig = validator<AgentConfig>(
  object<AgentConfig>({
    id: string({ pattern: CONFIG_ID_PATTERN, describe: 'letters, digits, ".", "_" and "-"' }),
    adapter: string({ nonEmpty: true }),
    model: optional(string({ nonEmpty: true })),
    params: optional(record(anyOf(string(), number(), boolean()))),
    files: optional(
      array(
        object<ConfigFile>({
          kind: oneOf(CONFIG_FILE_KINDS),
          path: string({ nonEmpty: true }),
          sha256: sha256(),
        }),
      ),
    ),
  }),
  (config, issues) => {
    const seen = new Set<string>();
    config.files?.forEach((file, i) => {
      if (seen.has(file.path)) issues.push({ path: `files[${i}].path`, message: `duplicate file "${file.path}"` });
      seen.add(file.path);
    });
  },
);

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
  /** Extra environment variables for the process, on top of the environment doki runs in. */
  env?: Record<string, string>;
}

/** What a host reported about one run, read from its raw output. Every field is optional. */
export interface AgentOutputSummary {
  tokens?: TokenUsage;
  costUsd?: number;
  /** Model round trips, as the host counts them. */
  turns?: number;
  toolCalls?: number;
  /** The host reported a failure (turn limit, API error, ...), even if it exited with 0. */
  error?: string;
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
  /** The command to run. May throw for a config the host cannot honour, e.g. an unknown param. */
  buildInvocation(input: AgentRunInput): AgentInvocation;
  /** Reads metrics from the complete output of a run. Returns undefined when nothing can be read. */
  parseOutput?(output: string): AgentOutputSummary | undefined;
  /**
   * True for an output line showing that the agent has given its final answer and the host is only waiting on
   * work the agent left behind (e.g. OpenCode waiting for background shell jobs, but not for a subagent the agent
   * still waits on). Doki then stops the host after a
   * short grace period and judges the run as finished, instead of letting it run into the time limit.
   */
  isDoneLine?(line: string): boolean;
  /** Extracts a clean version from `<binary> --version` output, e.g. "2.1.3" from "2.1.3 (Claude Code)". */
  parseVersion?(output: string): string | undefined;
  /** What the host needs from the user's environment when it runs in a sandbox. */
  readonly sandbox?: SandboxNeeds;
}

/**
 * A file from the user's home directory that a host needs inside a sandbox (login, settings).
 * It is copied into the run's private home, never mounted. Missing files are skipped.
 */
export interface HomeFile {
  /** Relative to the home directory, e.g. ".claude/.credentials.json". */
  path: string;
  /** JSON object: keep only these top-level keys (the others may name local paths or hold history). */
  keepKeys?: string[];
  /** SQLite database: keep the rows of these tables; every other table is emptied. */
  keepTables?: string[];
  /** Copy the file back after the run when the host changed it (e.g. refreshed login tokens). Whole files only. */
  writeBack?: boolean;
}

export interface SandboxNeeds {
  homeFiles?: HomeFile[];
  /** Environment variables passed in when set; `*` matches any run of characters, e.g. "ANTHROPIC_*". */
  env?: string[];
}
