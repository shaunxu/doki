import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, normalize, isAbsolute } from 'node:path';
import type { HomeFile, SandboxNeeds } from '@doki/schema';
import { makeTempDir } from '../util/workdir.ts';

export interface PrivateHome {
  /** The directory to use as the agent's home. */
  dir: string;
  /** An empty temporary directory for this run only, next to the home (for sandboxes that cannot give the agent its own `/tmp`). */
  tmp: string;
  /** Files that were copied in, relative to the home directory. */
  copied: string[];
  /** Copies `writeBack` files home when the host changed them and nothing else did, then deletes the directory. */
  finish(): Promise<void>;
}

const readOrUndefined = (path: string) => readFile(path).catch(() => undefined);

function keepKeys(content: Buffer, keys: readonly string[]): string | undefined {
  try {
    const value: unknown = JSON.parse(content.toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const kept = Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key)));
    return `${JSON.stringify(kept, null, 2)}\n`;
  } catch {
    return undefined;
  }
}

function keepTables(source: string, target: string, tables: readonly string[]): void {
  const from = new DatabaseSync(source, { readOnly: true });
  try {
    // A consistent snapshot that includes the write-ahead log.
    from.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  } finally {
    from.close();
  }
  const to = new DatabaseSync(target);
  try {
    const names = to
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String(row.name));
    for (const name of names) {
      if (!tables.includes(name)) to.exec(`DELETE FROM "${name.replaceAll('"', '""')}"`);
    }
    to.exec('VACUUM');
  } finally {
    to.close();
  }
}

/** Copies one declared file; returns false when it is missing or cannot be read in the declared form. */
async function copyHomeFile(file: HomeFile, from: string, to: string): Promise<boolean> {
  const content = await readOrUndefined(from);
  if (content === undefined) return false;
  await mkdir(dirname(to), { recursive: true });
  if (file.keepKeys) {
    const kept = keepKeys(content, file.keepKeys);
    if (kept === undefined) return false;
    await writeFile(to, kept, { mode: 0o600 });
    return true;
  }
  if (file.keepTables) {
    try {
      keepTables(from, to, file.keepTables);
      return true;
    } catch {
      await rm(to, { force: true });
      return false;
    }
  }
  await copyFile(from, to);
  return true;
}

function relativePath(path: string): string {
  const clean = normalize(path);
  if (isAbsolute(clean) || clean.startsWith('..')) throw new Error(`home file "${path}" must be relative to the home directory`);
  return clean;
}

/**
 * A fresh home directory for one sandboxed run holding only what the host declared it needs,
 * copied from `userHome` and filtered: login, not history. Created in `workDir` (default: the system temp directory).
 */
export async function preparePrivateHome(needs: SandboxNeeds | undefined, userHome: string, workDir?: string): Promise<PrivateHome> {
  const root = await makeTempDir('doki-home-', workDir);
  const dir = join(root, 'home');
  const tmp = join(root, 'tmp');
  const copied: string[] = [];
  const writeBacks: { from: string; to: string; original: Buffer }[] = [];
  try {
    await mkdir(dir);
    await mkdir(tmp);
    for (const file of needs?.homeFiles ?? []) {
      const path = relativePath(file.path);
      const from = join(userHome, path);
      const to = join(dir, path);
      if (!(await copyHomeFile(file, from, to))) continue;
      copied.push(path);
      if (file.writeBack && !file.keepKeys && !file.keepTables) {
        writeBacks.push({ from, to, original: (await readFile(to)) });
      }
    }
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  return {
    dir,
    tmp,
    copied,
    async finish() {
      try {
        for (const { from, to, original } of writeBacks) {
          const changed = await readOrUndefined(to);
          const current = await readOrUndefined(from);
          // Only when the agent's host changed it and the user's copy is still the one we started from.
          if (changed && !changed.equals(original) && current?.equals(original)) await writeFile(from, changed);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}
