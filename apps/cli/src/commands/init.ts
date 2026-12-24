import { relative } from 'node:path';
import type { Command } from 'commander';
import { createDoki } from '@doki/core';
import type { ProjectAgent } from '@doki/schema';
import type { CliContext } from '../context.ts';

export function registerInit(program: Command, { io, adapters }: CliContext): void {
  program
    .command('init')
    .description('Set up doki in a repository: .doki/, doki.config.ts and .gitignore entries')
    .option('-C, --repo <path>', 'repository to set up', io.cwd)
    .action(async (opts: { repo: string }) => {
      const doki = createDoki({ repo: opts.repo, adapters });
      // Prefill one config per installed host, using the host's default model.
      const agents: ProjectAgent[] = (await doki.detectAgents())
        .filter((a) => a.installed)
        .map((a) => ({ id: a.id, adapter: a.id }));
      const result = await doki.init({ agents });
      const show = (path: string) => relative(doki.repo, path) || path;

      io.out(
        result.configCreated
          ? `Created ${show(result.configFile)}${agents.length ? ` with agents: ${agents.map((a) => a.id).join(', ')}` : ''}`
          : `Kept existing ${show(result.configFile)}`,
      );
      const { gitignore } = result;
      if (gitignore.status === 'unchanged') io.out(`${show(gitignore.path)} already ignores doki's local data`);
      else io.out(`${gitignore.status === 'created' ? 'Created' : 'Updated'} ${show(gitignore.path)}: ${gitignore.added.join(', ')}`);
      if (result.workspace) {
        io.out(`Found a ${result.workspace.manager} workspace (${result.workspace.packages.join(', ')}): testCommands runs each package's test script in its directory.`);
        io.out('Check those commands; leave out packages whose tests cannot run here with mine.exclude.');
      }
      io.out('Commit .doki/suites/ and .doki/configs/ to share suites; runs stay local.');
      if (result.configCreated) io.out(`Next: check ${result.workspace ? 'testCommands' : 'testCommand'} in ${show(result.configFile)}, then doki mine --verify`);
    });
}
