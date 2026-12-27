import { spawn } from 'node:child_process';
import { Command } from 'commander';
import { CORE_VERSION, createDoki } from '@doki/core';
import type { Doki, Sandbox, WorkDirCheck } from '@doki/core';
import type { AgentAdapter } from '@doki/schema';
import { builtinAdapters } from './adapters.ts';
import { registerInit } from './commands/init.ts';
import { registerBaseline } from './commands/baseline.ts';
import { registerJudge } from './commands/judge.ts';
import { registerRegress } from './commands/regress.ts';
import { registerReport } from './commands/report.ts';
import { registerMine } from './commands/mine.ts';
import { registerRun } from './commands/run.ts';
import { registerSuite } from './commands/suite.ts';
import { askYesNo } from './confirm.ts';
import type { CliIO } from './context.ts';
import { nextSteps, type Progress } from './next-steps.ts';

export type { CliIO } from './context.ts';

export const CLI_VERSION = '0.0.0';

type LedgerProgress = Pick<Progress, 'config' | 'ledgerError' | 'suites' | 'report'>;

const NOTHING_YET: LedgerProgress = { config: { found: false }, suites: [], report: { generatedAt: '', suites: [] } };

/** How far this repository has come: config, suites, runs and baselines. */
async function ledgerProgress(doki: Doki): Promise<LedgerProgress> {
  let config: LedgerProgress['config'];
  try {
    config = { found: (await doki.projectConfig()) !== undefined };
  } catch (error) {
    return { ...NOTHING_YET, config: { found: true, error: (error as Error).message } };
  }
  try {
    return { config, suites: doki.listSuites(), report: doki.reportData() };
  } catch (error) {
    return { ...NOTHING_YET, config, ledgerError: (error as Error).message };
  }
}

export interface CliDeps {
  io?: Partial<CliIO>;
  adapters?: readonly AgentAdapter[];
  /** Sandboxes to choose from. Default: the ones built into core. */
  sandboxes?: readonly Sandbox[];
}

function openWithDefaultApp(path: string): void {
  const [command, args] =
    process.platform === 'darwin' ? ['open', [path]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', path]] : ['xdg-open', [path]];
  const child = spawn(command as string, args as string[], { detached: true, stdio: 'ignore' });
  child.on('error', () => {
    process.stderr.write(`doki: could not open ${path}; open it in a browser yourself\n`);
  });
  child.unref();
}

export function createProgram(deps: CliDeps = {}): Command {
  const io: CliIO = {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    cwd: process.cwd(),
    open: openWithDefaultApp,
    // Asked on stderr, so it stays visible when stdout is redirected. Injected io brings its own, or none.
    ...(!deps.io && process.stdin.isTTY && process.stderr.isTTY
      ? { confirm: (question: string) => askYesNo(question, process.stdin, process.stderr) }
      : {}),
    ...deps.io,
  };
  const adapters = deps.adapters ?? builtinAdapters;
  const sandboxes = deps.sandboxes;
  const ctx = { io, adapters, ...(sandboxes ? { sandboxes } : {}) };

  const program = new Command()
    .name('doki')
    .description('Put your coding agent to the test, on your own code.')
    .version(CLI_VERSION, '-v, --version')
    .exitOverride()
    .configureOutput({
      writeOut: (s) => io.out(s.trimEnd()),
      writeErr: (s) => io.err(s.trimEnd()),
    });

  program
    .command('doctor')
    .description('Check the repository and which agent hosts are installed')
    .option('-C, --repo <path>', 'repository to inspect', io.cwd)
    .option('--json', 'print the report as JSON')
    .action(async (opts: { repo: string; json?: boolean }) => {
      const doki = createDoki({ repo: opts.repo, adapters, ...(sandboxes ? { sandboxes } : {}) });
      const [repo, agents, sandboxStatus] = await Promise.all([doki.repoInfo(), doki.detectAgents(), doki.checkSandboxes()]);
      // A broken doki.config is reported by the next steps; the work directory check then falls back to the default.
      const workDir: WorkDirCheck = await doki.checkWorkDir().catch((error: Error) => ({ path: '', exists: false, tmpfs: false, warnings: [error.message] }));
      const ledger = repo.isGitRepo && repo.head ? await ledgerProgress(doki) : NOTHING_YET;
      const next = nextSteps({ repo, agents, sandboxes: sandboxStatus, platform: process.platform, ...ledger });
      const report = { cliVersion: CLI_VERSION, coreVersion: CORE_VERSION, repo, agents, sandboxes: sandboxStatus, workDir, next };

      if (opts.json) {
        io.out(JSON.stringify(report, null, 2));
        return;
      }
      io.out(`doki ${CLI_VERSION} (core ${CORE_VERSION})`);
      io.out(`repo   ${repo.path}`);
      io.out(repo.isGitRepo ? `       git ✓  HEAD ${repo.head?.slice(0, 7) ?? '(no commits)'}` : '       git ✗  not a git repository');
      for (const agent of agents) {
        const status = agent.installed ? `✓  ${agent.version ?? ''}` : '✗  not installed';
        io.out(`agent  ${agent.displayName.padEnd(12)} ${status}`);
      }
      for (const sandbox of sandboxStatus) {
        const auto = sandbox.autoOn.includes(process.platform) ? '  (auto)' : '';
        const status = sandbox.check.available
          ? `✓${auto}`
          : `✗  ${sandbox.check.reason}${sandbox.check.hint ? `: ${sandbox.check.hint}` : ''}`;
        io.out(`sandbox ${sandbox.kind.padEnd(11)} ${status}`);
      }
      if (sandboxStatus.length === 0) io.out('sandbox none available yet: agents run directly on this machine');
      const free = workDir.freeBytes !== undefined ? `  ${(workDir.freeBytes / 1024 ** 3).toFixed(1)} GB free` : '';
      if (workDir.warnings.length === 0) io.out(`workdir ${workDir.path}  ✓${free}`);
      else for (const [i, warning] of workDir.warnings.entries()) io.out(`${i === 0 ? `workdir ${workDir.path || '?'}  !` : '         '} ${warning}`);
      for (const [i, step] of next.entries()) io.out(`${i === 0 ? 'next' : '    '}   ${step}`);
    });

  registerInit(program, { io, adapters });
  registerMine(program, { io, adapters });
  registerSuite(program, { io, adapters });
  registerRun(program, ctx);
  registerJudge(program, { io, adapters });
  registerBaseline(program, { io, adapters });
  registerRegress(program, { io, adapters });
  registerReport(program, { io, adapters });

  return program;
}

export async function run(argv: readonly string[], deps?: CliDeps): Promise<void> {
  await createProgram(deps).parseAsync([...argv]);
}
