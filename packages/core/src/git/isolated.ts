import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { makeTempDir } from '../util/workdir.ts';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { git } from './git.ts';

const execFileAsync = promisify(execFile);

/** Branch name inside an isolated checkout. Deliberately bland: it should not hint at evaluation. */
export const ISOLATED_BRANCH = 'work';

export interface IsolatedCheckout {
  path: string;
  remove(): Promise<void>;
}

/**
 * A standalone repository holding `commit` and its ancestors only: no later commits,
 * no other branches or tags, no link back to the source repository. Unlike a worktree,
 * an agent working here cannot find the reference solution in git history.
 * It goes in `dir` if given, else in a new directory in `workDir` (default: the system temp directory).
 */
export async function createIsolatedCheckout(repo: string, commit: string, dir?: string, workDir?: string): Promise<IsolatedCheckout> {
  const path = dir ?? (await makeTempDir('doki-run-', workDir));
  const remove = () => rm(path, { recursive: true, force: true });
  const tempRef = `refs/doki/tmp/${randomBytes(6).toString('hex')}`;
  try {
    await mkdir(path, { recursive: true });
    await git(path, ['init', '-q', '-b', ISOLATED_BRANCH]);
    await git(repo, ['update-ref', tempRef, commit]);
    try {
      // No reflog and no FETCH_HEAD afterwards: neither should reveal where the history came from.
      await git(path, [
        '-c',
        'core.logAllRefUpdates=false',
        'fetch',
        '-q',
        '--no-tags',
        '--update-head-ok',
        resolve(repo),
        `${tempRef}:refs/heads/${ISOLATED_BRANCH}`,
      ]);
    } finally {
      await git(repo, ['update-ref', '-d', tempRef]).catch(() => undefined);
    }
    await rm(join(path, '.git', 'FETCH_HEAD'), { force: true });
    await git(path, ['reset', '-q', '--hard', ISOLATED_BRANCH]);
  } catch (error) {
    await remove();
    throw error;
  }
  return { path, remove };
}

/** Writes `paths` as they are in `commit` of `repo` into `dest`, byte for byte. */
export async function copyFilesFromCommit(repo: string, commit: string, paths: readonly string[], dest: string): Promise<void> {
  const root = resolve(dest);
  for (const path of paths) {
    const target = resolve(root, path);
    if (!target.startsWith(root + sep)) throw new Error(`refusing to write outside the checkout: ${path}`);
    const { stdout } = await execFileAsync('git', ['show', `${commit}:${path}`], {
      cwd: repo,
      encoding: 'buffer',
      maxBuffer: 256 * 1024 * 1024,
    });
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, stdout);
  }
}
