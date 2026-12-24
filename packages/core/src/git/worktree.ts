import { rm } from 'node:fs/promises';
import { makeTempDir } from '../util/workdir.ts';
import { git } from './git.ts';

export interface Worktree {
  path: string;
  /** Detaches the worktree at `commit`, discarding local changes but keeping untracked files such as installed dependencies. */
  checkout(commit: string): Promise<void>;
  remove(): Promise<void>;
}

/**
 * Creates a detached worktree of `repo` at `commit` in a fresh directory: `dir` if given, else a new
 * directory in `workDir` (default: the system temp directory).
 */
export async function createWorktree(repo: string, commit: string, dir?: string, workDir?: string): Promise<Worktree> {
  const path = dir ?? (await makeTempDir('doki-wt-', workDir));
  await git(repo, ['worktree', 'add', '--detach', '--force', path, commit]);
  return {
    path,
    async checkout(target) {
      await git(path, ['checkout', '--detach', '--force', '--quiet', target]);
    },
    async remove() {
      await git(repo, ['worktree', 'remove', '--force', '--force', path]).catch(() => undefined);
      await rm(path, { recursive: true, force: true });
      await git(repo, ['worktree', 'prune']).catch(() => undefined);
    },
  };
}

/** Runs `fn` in a temporary worktree (in `workDir`, default the system temp directory) and always removes it afterwards. */
export async function withWorktree<T>(repo: string, commit: string, fn: (worktree: Worktree) => Promise<T>, workDir?: string): Promise<T> {
  const worktree = await createWorktree(repo, commit, undefined, workDir);
  try {
    return await fn(worktree);
  } finally {
    await worktree.remove();
  }
}

/** Of `paths`, those that exist in `commit`. */
export async function existingPaths(repo: string, commit: string, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const listed = await git(repo, ['ls-tree', '-r', '--name-only', commit, '--', ...paths]);
  const present = new Set(listed.split('\n').filter(Boolean));
  return paths.filter((p) => present.has(p));
}
