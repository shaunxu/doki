import { access, realpath } from 'node:fs/promises';
import { dirname, delimiter, isAbsolute, join, relative, resolve } from 'node:path';

const exists = (path: string) => access(path).then(() => true, () => false);

/** The executable `name` resolves to on `path`, following symlinks. */
export async function findExecutable(name: string, path: string | undefined): Promise<string | undefined> {
  if (isAbsolute(name)) return (await exists(name)) ? realpath(name) : undefined;
  for (const dir of (path ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (await exists(candidate)) return realpath(candidate);
  }
  return undefined;
}

/**
 * What a sandboxed agent needs to see read-only to start and work like it does here: the directories on
 * its PATH, the host binary behind any symlink, the node installation doki runs on and corepack's
 * package manager downloads.
 */
export async function toolchainPaths(options: {
  path: string | undefined;
  binary: string;
  home: string;
  corepackHome?: string;
}): Promise<string[]> {
  const paths: string[] = [];
  for (const dir of (options.path ?? '').split(delimiter)) {
    if (dir && isAbsolute(dir) && (await exists(dir))) paths.push(dir);
  }
  const binary = await findExecutable(options.binary, options.path);
  if (binary) paths.push(binary);
  paths.push(dirname(dirname(await realpath(process.execPath))));
  const corepack = options.corepackHome ?? join(options.home, '.cache', 'node', 'corepack');
  if (await exists(corepack)) paths.push(corepack);
  // Never the home directory itself or anything above it: that would expose all of it to the agent.
  const home = resolve(options.home);
  const coversHome = (path: string) => !relative(resolve(path), home).startsWith('..');
  return [...new Set(paths)].filter((path) => !coversHome(path));
}
