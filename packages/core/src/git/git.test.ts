import { afterEach, describe, expect, it } from 'vitest';
import { createTempDir, createTempRepo, type TempDir } from '@doki/testkit';
import { headCommit, isGitRepo } from './git.ts';

describe('git helpers', () => {
  const dirs: TempDir[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => d.cleanup()));
  });

  it('detects a repository and its HEAD', async () => {
    const repo = await createTempRepo([{ message: 'init', files: { 'README.md': '# hi' } }]);
    dirs.push(repo);
    expect(await isGitRepo(repo.path)).toBe(true);
    expect(await headCommit(repo.path)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('reports a plain directory as not a repository', async () => {
    const dir = await createTempDir();
    dirs.push(dir);
    expect(await isGitRepo(dir.path)).toBe(false);
    expect(await headCommit(dir.path)).toBeUndefined();
  });
});
