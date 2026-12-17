import type { AgentAdapter } from '@doki/schema';

export interface CliIO {
  out(line: string): void;
  err(line: string): void;
  cwd: string;
}

/** What every command needs; injected so tests can capture output and swap adapters. */
export interface CliContext {
  io: CliIO;
  adapters: readonly AgentAdapter[];
}
