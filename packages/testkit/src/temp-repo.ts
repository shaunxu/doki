import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface TempDir {
  path: string;
  cleanup(): Promise<void>;
}

export async function createTempDir(prefix = 'doki-test-'): Promise<TempDir> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

export interface TempCommit {
  message: string;
  /** Relative path → file content. */
  files: Record<string, string>;
}

export interface TempRepo extends TempDir {
  git(...args: string[]): Promise<string>;
  /** Writes the files, commits them and returns the new commit hash. */
  commit(commit: TempCommit): Promise<string>;
}

/** Creates a throwaway git repository with an isolated identity and no signing. */
export async function createTempRepo(commits: TempCommit[] = []): Promise<TempRepo> {
  const dir = await createTempDir('doki-repo-');
  const git = async (...args: string[]) => {
    const { stdout } = await execFileAsync('git', args, { cwd: dir.path });
    return stdout.trim();
  };
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Doki Test');
  await git('config', 'user.email', 'test@doki.invalid');
  await git('config', 'commit.gpgsign', 'false');

  const commit = async ({ message, files }: TempCommit) => {
    for (const [file, content] of Object.entries(files)) {
      const target = join(dir.path, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };

  for (const c of commits) await commit(c);
  return { ...dir, git, commit };
}
