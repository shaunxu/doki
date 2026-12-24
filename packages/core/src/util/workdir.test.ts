import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOW_SPACE_BYTES, checkWorkDir, makeTempDir, resolveWorkDir, workDirWarnings } from './workdir.ts';

describe('work directory', () => {
  const repo = '/home/me/project';

  it('defaults to the system temp directory and resolves paths against the repository', () => {
    expect(resolveWorkDir(repo)).toBe(tmpdir());
    expect(resolveWorkDir(repo, '../doki-work')).toBe('/home/me/doki-work');
    expect(resolveWorkDir(repo, '/data/doki')).toBe('/data/doki');
    expect(resolveWorkDir(repo, '../project-tmp')).toBe('/home/me/project-tmp');
  });

  it('refuses a directory inside the repository, where an agent could reach its history', () => {
    expect(() => resolveWorkDir(repo, '.doki/tmp')).toThrow(/inside the repository/);
    expect(() => resolveWorkDir(repo, '.')).toThrow(/inside the repository/);
    expect(() => resolveWorkDir(repo, '/home/me/project/sub')).toThrow(/inside the repository/);
  });

  it('creates temporary directories in it, creating it first', async () => {
    const root = await mkdtemp(join(tmpdir(), 'doki-workdir-test-'));
    try {
      const dir = await makeTempDir('doki-wt-', join(root, 'deep', 'work'));
      expect(dirname(dir)).toBe(join(root, 'deep', 'work'));
      expect(dir).toMatch(/doki-wt-[^/]+$/);
      expect(existsSync(dir)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('warns about tmpfs on Linux and about little free space', () => {
    const tmpfs = 0x01021994;
    const plenty = 50 * 1024 ** 3;
    expect(workDirWarnings({ type: tmpfs, freeBytes: plenty }, 'linux')).toEqual({
      tmpfs: true,
      warnings: ['memory-backed (tmpfs): checkouts and dependencies use RAM; set workDir in doki.config to a directory on a disk with room'],
    });
    expect(workDirWarnings({ type: tmpfs, freeBytes: plenty }, 'darwin')).toEqual({ tmpfs: false, warnings: [] });
    expect(workDirWarnings({ type: 0xef53, freeBytes: plenty }, 'linux')).toEqual({ tmpfs: false, warnings: [] });
    expect(workDirWarnings({ type: 0xef53, freeBytes: LOW_SPACE_BYTES - 1 }, 'linux').warnings).toEqual([
      'only 5.0 GB free; set workDir in doki.config to a directory on a disk with room',
    ]);
  });

  it('checks the filesystem of a directory that does not exist yet through its parent', async () => {
    const check = await checkWorkDir(join(tmpdir(), 'doki-not-created-yet', 'work'));
    expect(check).toMatchObject({ exists: false });
    expect(check.freeBytes).toBeGreaterThan(0);
    expect((await checkWorkDir(tmpdir())).exists).toBe(true);
  });
});
