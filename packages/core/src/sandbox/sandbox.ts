import { bwrapSandbox } from './bwrap.ts';
import { seatbeltSandbox } from './seatbelt.ts';

/**
 * Sandboxes keep the agent away from the rest of the machine: the source repository, credentials,
 * other programs' history and files other runs left behind. Like adapters, a sandbox only describes
 * the command to run; the runner starts it.
 */

/** The command an adapter asked for. */
export interface SandboxCommand {
  command: string;
  args: readonly string[];
}

/** Everything a sandbox needs to know about one agent run. Paths are on this machine. */
export interface SandboxSpec {
  /** The run's working copy; the agent may change it. */
  checkout: string;
  /** The run's private home, prepared by doki, and the path it should appear at inside (`HOME` is set to it). */
  home: { source: string; target: string };
  /** An empty temporary directory for this run only, removed afterwards; for sandboxes that cannot give the agent its own `/tmp`. */
  tmp: string;
  /** Toolchain paths (host binary, node, PATH entries) to expose read-only at the same path. */
  readOnly: readonly string[];
  /** The complete environment of the agent process. */
  env: Readonly<Record<string, string>>;
}

/** The process to spawn for the run. `env` is its complete environment. */
export interface WrappedCommand {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export type SandboxCheck = { available: true } | { available: false; reason: string; hint?: string };

export interface Sandbox {
  /** Name used in `--sandbox` and `doki.config`, and recorded with every run. */
  readonly kind: string;
  /** Platforms where `auto` picks this sandbox, in order of registration. Empty: only when named. */
  readonly autoOn: readonly string[];
  /** Whether it can be used on this machine, with a hint at how to fix it when not. */
  check(): Promise<SandboxCheck>;
  /** Where the working copy appears inside; the agent is started there. */
  workdir(checkout: string): string;
  /**
   * Where the private home appears inside. Absent: at the user's home path, so hosts find their files where
   * they always are; a sandbox that cannot remap paths returns the private home itself.
   */
  homePath?(privateHome: string, userHome: string): string;
  wrap(command: SandboxCommand, spec: SandboxSpec): WrappedCommand;
}

export const NO_SANDBOX = 'none';
export const AUTO_SANDBOX = 'auto';

/** Runs the agent directly on this machine, as before sandboxes existed. */
export const noSandbox: Sandbox = {
  kind: NO_SANDBOX,
  autoOn: [],
  check: async () => ({ available: true }),
  workdir: (checkout) => checkout,
  wrap: (command, spec) => ({ command: command.command, args: [...command.args], cwd: spec.checkout, env: { ...spec.env } }),
};

/** The sandboxes built into doki, in the order `auto` tries them. */
export const BUILTIN_SANDBOXES: readonly Sandbox[] = [bwrapSandbox, seatbeltSandbox];

export interface SandboxStatus {
  kind: string;
  autoOn: readonly string[];
  check: SandboxCheck;
}

export async function checkSandboxes(sandboxes: readonly Sandbox[]): Promise<SandboxStatus[]> {
  return Promise.all(sandboxes.map(async (s) => ({ kind: s.kind, autoOn: s.autoOn, check: await s.check() })));
}

const unavailable = (kind: string, check: Exclude<SandboxCheck, { available: true }>) =>
  `sandbox "${kind}" cannot run here: ${check.reason}${check.hint ? ` (${check.hint})` : ''}`;

/**
 * Picks the sandbox for a run. `auto` takes the first sandbox registered for this platform that works here.
 * Never falls back to no sandbox on its own: that has to be asked for with `none`.
 */
export async function resolveSandbox(
  choice: string,
  sandboxes: readonly Sandbox[],
  platform: string = process.platform,
): Promise<Sandbox> {
  if (choice === NO_SANDBOX) return noSandbox;
  if (choice === AUTO_SANDBOX) {
    const candidates = sandboxes.filter((s) => s.autoOn.includes(platform));
    if (candidates.length === 0) {
      throw new Error(`no sandbox is available for ${platform} yet; run with --sandbox none to run agents without one`);
    }
    const problems: string[] = [];
    for (const sandbox of candidates) {
      const check = await sandbox.check();
      if (check.available) return sandbox;
      problems.push(unavailable(sandbox.kind, check));
    }
    throw new Error(`${problems.join('; ')}; or run with --sandbox none to run agents without one`);
  }
  const sandbox = sandboxes.find((s) => s.kind === choice);
  if (!sandbox) {
    const known = [AUTO_SANDBOX, ...sandboxes.map((s) => s.kind), NO_SANDBOX].join(', ');
    throw new Error(`unknown sandbox "${choice}"; available: ${known}`);
  }
  const check = await sandbox.check();
  if (!check.available) throw new Error(unavailable(sandbox.kind, check));
  return sandbox;
}
