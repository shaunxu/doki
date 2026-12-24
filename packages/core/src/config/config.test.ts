import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempDir, createTempRepo, type TempDir } from '@doki/testkit';
import { GITIGNORE_ENTRIES, guessCommands, initProject, renderConfigTemplate } from './init.ts';
import { ProjectConfigError, loadProjectConfig } from './load.ts';

describe('project config', () => {
  let dir: TempDir | undefined;
  afterEach(async () => dir?.cleanup());

  it('returns undefined without a config file', async () => {
    dir = await createTempDir();
    expect(await loadProjectConfig(dir.path)).toBeUndefined();
  });

  it('loads a TypeScript config with type annotations', async () => {
    dir = await createTempDir();
    writeFileSync(
      join(dir.path, 'doki.config.ts'),
      "const repeat: number = 2;\nexport default { testCommand: 'npm test -- {files}', repeat, agents: [{ id: 'cc', adapter: 'claude-code' }] };\n",
    );
    const loaded = await loadProjectConfig(dir.path);
    expect(loaded).toEqual({
      path: join(dir.path, 'doki.config.ts'),
      config: { testCommand: 'npm test -- {files}', repeat: 2, agents: [{ id: 'cc', adapter: 'claude-code' }] },
    });
  });

  it('loads JSON and picks up edits', async () => {
    dir = await createTempDir();
    const path = join(dir.path, 'doki.config.json');
    writeFileSync(path, JSON.stringify({ repeat: 1 }));
    expect((await loadProjectConfig(dir.path))?.config).toEqual({ repeat: 1 });
    writeFileSync(path, JSON.stringify({ repeat: 4 }));
    expect((await loadProjectConfig(dir.path))?.config).toEqual({ repeat: 4 });
  });

  it('names the file and field of an invalid config', async () => {
    dir = await createTempDir();
    writeFileSync(join(dir.path, 'doki.config.mjs'), 'export default { repeat: 0, agent: [] };\n');
    const error = await loadProjectConfig(dir.path).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProjectConfigError);
    expect((error as Error).message).toBe('doki.config.mjs: repeat: must be >= 1; agent: is not a known property');
  });

  it('rejects a missing default export, broken JSON and several config files', async () => {
    dir = await createTempDir();
    writeFileSync(join(dir.path, 'doki.config.mjs'), 'export const repeat = 1;\n');
    await expect(loadProjectConfig(dir.path)).rejects.toThrow(/doki.config.mjs: needs a default export/);
    writeFileSync(join(dir.path, 'doki.config.json'), '{');
    await expect(loadProjectConfig(dir.path)).rejects.toThrow(/several config files \(doki.config.mjs, doki.config.json\)/);
  });
});

describe('doki init', () => {
  let dir: TempDir | undefined;
  afterEach(async () => dir?.cleanup());

  it('creates .doki, a loadable config and .gitignore entries', async () => {
    dir = await createTempRepo([
      {
        message: 'init',
        files: { 'package.json': JSON.stringify({ type: 'module', scripts: { test: 'vitest' } }), 'pnpm-lock.yaml': '' },
      },
    ]);
    const result = await initProject(dir.path, { agents: [{ id: 'claude-code', adapter: 'claude-code' }] });
    expect(result).toEqual({
      configFile: join(dir.path, 'doki.config.ts'),
      configCreated: true,
      gitignore: { path: join(dir.path, '.gitignore'), status: 'created', added: [...GITIGNORE_ENTRIES] },
    });
    expect(readFileSync(join(dir.path, '.gitignore'), 'utf8')).toBe(
      '# doki: local evaluation data\n.doki/runs/\n.doki/baselines/\n.doki/candidates.json\n.doki/verify/\n.doki/draft.json\n.doki/report.html\n',
    );
    expect((await loadProjectConfig(dir.path))?.config).toEqual({
      testCommand: 'pnpm test {files}',
      setupCommand: 'pnpm install --frozen-lockfile',
      repeat: 3,
      timeouts: { agent: 30, test: 10, setup: 15 },
      agents: [{ id: 'claude-code', adapter: 'claude-code' }],
    });
  });

  it('never overwrites on a second run and only adds missing ignore lines', async () => {
    dir = await createTempRepo([{ message: 'init', files: { '.gitignore': 'node_modules\n/.doki/runs/' } }]);
    const first = await initProject(dir.path);
    expect(first.gitignore).toMatchObject({ status: 'updated', added: ['.doki/baselines/', '.doki/candidates.json', '.doki/verify/', '.doki/draft.json', '.doki/report.html'] });
    expect(readFileSync(join(dir.path, '.gitignore'), 'utf8')).toBe(
      'node_modules\n/.doki/runs/\n\n# doki: local evaluation data\n.doki/baselines/\n.doki/candidates.json\n.doki/verify/\n.doki/draft.json\n.doki/report.html\n',
    );

    // No "type": "module": the config is written as .mts so Node loads it as ESM without warnings.
    expect(first.configFile).toBe(join(dir.path, 'doki.config.mts'));
    writeFileSync(first.configFile, 'export default { repeat: 5 };\n');
    const second = await initProject(dir.path, { agents: [{ id: 'x', adapter: 'claude-code' }] });
    expect(second).toMatchObject({ configCreated: false, gitignore: { status: 'unchanged', added: [] } });
    expect(readFileSync(first.configFile, 'utf8')).toBe('export default { repeat: 5 };\n');
  });

  it('keeps an existing config of another kind and respects a fully ignored .doki', async () => {
    dir = await createTempRepo([{ message: 'init', files: { '.gitignore': '.doki/\n', 'doki.config.json': '{}' } }]);
    const result = await initProject(dir.path);
    expect(result).toMatchObject({ configFile: join(dir.path, 'doki.config.json'), configCreated: false });
    expect(result.gitignore.status).toBe('unchanged');
  });

  it('refuses a directory that is not a git repository', async () => {
    dir = await createTempDir();
    await expect(initProject(dir.path)).rejects.toThrow(/not a git repository/);
  });

  it('writes a template that loads even without guesses or agents', async () => {
    dir = await createTempDir();
    writeFileSync(join(dir.path, 'doki.config.ts'), renderConfigTemplate({}, []));
    expect((await loadProjectConfig(dir.path))?.config).toEqual({ repeat: 3, timeouts: { agent: 30, test: 10, setup: 15 }, agents: [] });
  });

  it('runs tests per package in a workspace', async () => {
    dir = await createTempRepo([
      {
        message: 'init',
        files: {
          'package.json': JSON.stringify({ type: 'module', scripts: { test: 'pnpm -r test' } }),
          'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - apps/web # the site\n  - '!**/test/**'\nonlyBuiltDependencies:\n  - esbuild\n",
        },
      },
    ]);
    const result = await initProject(dir.path);
    expect(result.workspace).toEqual({ manager: 'pnpm', packages: ['packages/*', 'apps/web'] });
    expect((await loadProjectConfig(dir.path))?.config).toMatchObject({
      testCommands: [
        { match: 'packages/*', command: 'pnpm test {files}' },
        { match: 'apps/web', command: 'pnpm test {files}' },
      ],
      setupCommand: 'pnpm install --frozen-lockfile',
    });
    expect((await loadProjectConfig(dir.path))?.config.testCommand).toBeUndefined();
  });

  it('reads npm and yarn workspaces from package.json', async () => {
    dir = await createTempDir();
    writeFileSync(join(dir.path, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }));
    expect(await guessCommands(dir.path)).toEqual({ setupCommand: 'npm install', workspace: { manager: 'npm', packages: ['packages/*'] } });
    writeFileSync(join(dir.path, 'yarn.lock'), '');
    writeFileSync(join(dir.path, 'package.json'), JSON.stringify({ workspaces: { packages: ['libs/*', 7] } }));
    expect(await guessCommands(dir.path)).toMatchObject({ workspace: { manager: 'yarn', packages: ['libs/*'] } });
    writeFileSync(join(dir.path, 'doki.config.ts'), renderConfigTemplate({ workspace: { manager: 'npm', packages: ['libs/*'] } }, []));
    expect((await loadProjectConfig(dir.path))?.config.testCommands).toEqual([{ match: 'libs/*', command: 'npm test -- {files}' }]);
  });

  it('guesses commands from the project files', async () => {
    dir = await createTempDir();
    expect(await guessCommands(dir.path)).toEqual({});
    writeFileSync(join(dir.path, 'go.mod'), 'module x');
    expect(await guessCommands(dir.path)).toEqual({ testCommand: 'go test ./...' });
    writeFileSync(join(dir.path, 'package.json'), '{}');
    writeFileSync(join(dir.path, 'package-lock.json'), '{}');
    expect(await guessCommands(dir.path)).toEqual({ setupCommand: 'npm ci' });
    writeFileSync(join(dir.path, 'package.json'), JSON.stringify({ scripts: { test: 'jest' } }));
    expect(await guessCommands(dir.path)).toEqual({ testCommand: 'npm test -- {files}', setupCommand: 'npm ci' });
  });
});
