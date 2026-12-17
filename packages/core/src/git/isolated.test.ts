import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { git } from './git.ts';
import { copyFilesFromCommit, createIsolatedCheckout } from './isolated.ts';

describe('isolated checkout', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  it('contains the commit and its history, and nothing after it', async () => {
    repo = await createTempRepo([{ message: 'one', files: { 'a.txt': '1' } }]);
    const base = await repo.commit({ message: 'two', files: { 'a.txt': '2' } });
    const later = await repo.commit({ message: 'answer', files: { 'a.txt': '3', 'b.bin': String.fromCharCode(0, 1) } });
    await repo.git('tag', 'v1', later);
    await repo.git('branch', 'other', later);

    const checkout = await createIsolatedCheckout(repo.path, base);
    try {
      expect(await readFile(join(checkout.path, 'a.txt'), 'utf8')).toBe('2');
      expect(await git(checkout.path, ['log', '--all', '--format=%s'])).toBe('two\none');
      expect(await git(checkout.path, ['tag'])).toBe('');
      expect(await git(checkout.path, ['branch', '--format=%(refname:short)'])).toBe('work');
      await expect(git(checkout.path, ['cat-file', '-e', later])).rejects.toThrow();
      expect(await git(checkout.path, ['remote'])).toBe('');
      expect(existsSync(join(checkout.path, '.git', 'FETCH_HEAD'))).toBe(false);
      expect(await git(checkout.path, ['status', '--porcelain'])).toBe('');
      // The temporary ref used for fetching is gone from the source repository.
      expect(await repo.git('for-each-ref', 'refs/doki')).toBe('');

      await copyFilesFromCommit(repo.path, later, ['b.bin', 'a.txt'], checkout.path);
      expect([...(await readFile(join(checkout.path, 'b.bin')))]).toEqual([0, 1]);
      expect(await readFile(join(checkout.path, 'a.txt'), 'utf8')).toBe('3');
      await expect(copyFilesFromCommit(repo.path, later, ['../escape'], checkout.path)).rejects.toThrow(/outside the checkout/);
    } finally {
      await checkout.remove();
    }
    expect(existsSync(checkout.path)).toBe(false);
  });

  it('cleans up when the commit does not exist', async () => {
    repo = await createTempRepo([{ message: 'one', files: { 'a.txt': '1' } }]);
    await expect(createIsolatedCheckout(repo.path, 'f'.repeat(40))).rejects.toThrow();
  });
});
