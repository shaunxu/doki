import { spawn } from 'node:child_process';
import { Command } from 'commander';
import { CORE_VERSION, createDoki } from '@doki/core';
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
import type { CliIO } from './context.ts';

export type { CliIO } from './context.ts';

export const CLI_VERSION = '0.0.0';

export interface CliDeps {
  io?: Partial<CliIO>;
  adapters?: readonly AgentAdapter[];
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
    ...deps.io,
  };
  const adapters = deps.adapters ?? builtinAdapters;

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
      const doki = createDoki({ repo: opts.repo, adapters });
      const [repo, agents] = await Promise.all([doki.repoInfo(), doki.detectAgents()]);
      const report = { cliVersion: CLI_VERSION, coreVersion: CORE_VERSION, repo, agents };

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
    });

  registerInit(program, { io, adapters });
  registerMine(program, { io, adapters });
  registerSuite(program, { io, adapters });
  registerRun(program, { io, adapters });
  registerJudge(program, { io, adapters });
  registerBaseline(program, { io, adapters });
  registerRegress(program, { io, adapters });
  registerReport(program, { io, adapters });

  return program;
}

export async function run(argv: readonly string[], deps?: CliDeps): Promise<void> {
  await createProgram(deps).parseAsync([...argv]);
}
