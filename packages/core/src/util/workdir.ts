import { mkdir, mkdtemp, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** Free space below which `doctor` warns: a large monorepo checkout plus its dependencies needs several GB. */
export const LOW_SPACE_BYTES = 5 * 1024 ** 3;
/** `statfs` type of tmpfs on Linux. */
const TMPFS_MAGIC = 0x01021994;

/**
 * The directory doki creates temporary checkouts and homes in: `workDir` from doki.config resolved against
 * the repository, or the system temp directory. Refuses a directory inside the repository: an agent there
 * could walk up into the repository and read the reference solution from its history.
 */
export function resolveWorkDir(repo: string, workDir?: string): string {
  if (workDir === undefined) return tmpdir();
  const root = resolve(repo);
  const dir = resolve(root, workDir);
  const rel = relative(root, dir);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
    throw new Error(`workDir "${workDir}" is inside the repository; choose a directory outside it`);
  }
  return dir;
}

/** A new, empty directory named `<prefix>XXXXXX` in `workDir` (created if missing), or in the system temp directory. */
export async function makeTempDir(prefix: string, workDir?: string): Promise<string> {
  const base = workDir ?? tmpdir();
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, prefix));
}

export interface WorkDirStats {
  /** Filesystem type as `statfs` reports it. */
  type: number;
  /** Bytes available to unprivileged users. */
  freeBytes: number;
}

export interface WorkDirCheck {
  path: string;
  exists: boolean;
  /** Memory-backed (tmpfs): checkouts and installed dependencies take RAM. */
  tmpfs: boolean;
  freeBytes?: number;
  /** Why the directory may be a poor place for checkouts, with what to do. Empty when it looks fine. */
  warnings: string[];
}

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** The warnings for a work directory with these stats. Pure; tmpfs is only recognised on Linux. */
export function workDirWarnings(stats: WorkDirStats, platform: string = process.platform): Pick<WorkDirCheck, 'tmpfs' | 'warnings'> {
  const tmpfs = platform === 'linux' && stats.type === TMPFS_MAGIC;
  const warnings: string[] = [];
  const fix = 'set workDir in doki.config to a directory on a disk with room';
  if (tmpfs) warnings.push(`memory-backed (tmpfs): checkouts and dependencies use RAM; ${fix}`);
  if (stats.freeBytes < LOW_SPACE_BYTES) warnings.push(`only ${gb(stats.freeBytes)} free; ${fix}`);
  return { tmpfs, warnings };
}

/** Checks the filesystem of `path` (or of its nearest existing parent, when it does not exist yet). */
export async function checkWorkDir(path: string, platform: string = process.platform): Promise<WorkDirCheck> {
  let probe = resolve(path);
  let exists = true;
  for (;;) {
    try {
      const stats = await statfs(probe);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      return { path, exists, freeBytes, ...workDirWarnings({ type: Number(stats.type), freeBytes }, platform) };
    } catch (error) {
      const parent = dirname(probe);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === probe) {
        return { path, exists: false, tmpfs: false, warnings: [`cannot be checked: ${(error as Error).message}`] };
      }
      exists = false;
      probe = parent;
    }
  }
}
