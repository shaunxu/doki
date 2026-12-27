import type { Sandbox } from '@doki/core';
import type { AgentAdapter } from '@doki/schema';

export interface CliIO {
  out(line: string): void;
  err(line: string): void;
  cwd: string;
  /** Opens a file in the default application (e.g. a report in the browser). */
  open(path: string): void;
  /** Asks a yes/no question. Absent when nobody can answer, e.g. in CI. */
  confirm?(question: string): Promise<boolean>;
}

/** What every command needs; injected so tests can capture output and swap adapters. */
export interface CliContext {
  io: CliIO;
  adapters: readonly AgentAdapter[];
  /** Sandboxes to choose from; core's built-in ones when absent. */
  sandboxes?: readonly Sandbox[];
}
