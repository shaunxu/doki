import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentEnvironment } from './agent-env.ts';

const repo = '/home/user/project';
const cwd = '/tmp/doki-run-abc';

describe('agentEnvironment', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('drops what npm and pnpm set when doki runs from a package script', async () => {
    const env = await agentEnvironment(
      {
        HOME: '/home/user',
        npm_lifecycle_script: 'doki run --suite s',
        npm_config_user_agent: 'pnpm/10',
        PNPM_SCRIPT_SRC_DIR: '/elsewhere',
        INIT_CWD: '/home/user',
        OLDPWD: '/home/user',
      },
      repo,
      cwd,
    );
    expect(env).toEqual({ HOME: '/home/user', PWD: cwd });
  });

  it('points PWD at the working copy', async () => {
    expect((await agentEnvironment({ PWD: repo }, repo, cwd)).PWD).toBe(cwd);
  });

  it('removes only the PATH entries inside the repository', async () => {
    const path = [`${repo}/node_modules/.bin`, '/usr/bin', `${repo}-tools/bin`, repo, '/bin'].join(delimiter);
    const env = await agentEnvironment({ PATH: path }, repo, cwd);
    expect(env.PATH).toBe(['/usr/bin', `${repo}-tools/bin`, '/bin'].join(delimiter));
  });

  it('drops any other variable that names the repository', async () => {
    const env = await agentEnvironment(
      { EDITOR_STATE: `${repo}/.vscode`, LIST: `/a:${repo}`, SIBLING: `${repo}2/x`, LANG: 'C.UTF-8' },
      repo,
      cwd,
    );
    expect(env).toEqual({ SIBLING: `${repo}2/x`, LANG: 'C.UTF-8', PWD: cwd });
  });

  it('keeps paths into the working copy when it lives inside the repository', async () => {
    const own = `${repo}/.doki/runs/r1/worktree`;
    const env = await agentEnvironment(
      { PATH: [`${own}/node_modules/.bin`, `${repo}/node_modules/.bin`].join(delimiter), CACHE: `${own}/.cache` },
      repo,
      own,
    );
    expect(env).toEqual({ PATH: `${own}/node_modules/.bin`, CACHE: `${own}/.cache`, PWD: own });
  });

  it('recognises the repository through a symlink', async () => {
    // The real path: on macOS the temporary directory itself sits behind a symlink (/var -> /private/var).
    dir = await realpath(await mkdtemp(join(tmpdir(), 'doki-env-')));
    const link = join(dir, 'link');
    await symlink(dir, link);
    const env = await agentEnvironment({ REAL: `${dir}/x`, VIA_LINK: `${link}/y`, OTHER: '/opt' }, link, cwd);
    expect(env).toEqual({ OTHER: '/opt', PWD: cwd });
  });
});
