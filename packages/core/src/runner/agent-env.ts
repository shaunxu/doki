import { realpath } from 'node:fs/promises';
import { delimiter, resolve } from 'node:path';

/** Variables set by npm, pnpm and the shell that point at the directory doki was started from. */
const LAUNCH_VARIABLE = /^(?:npm_|pnpm_)|^(?:INIT_CWD|OLDPWD)$/i;
/** Characters that continue a path, so `/a/repo` does not match `/a/repo-other`. */
const PATH_CHAR = /[\w.-]/;

async function withRealpath(path: string): Promise<string[]> {
  const given = resolve(path);
  const real = await realpath(given).catch(() => given);
  return real === given ? [given] : [given, real];
}

function startsWithPath(value: string, at: number, paths: readonly string[]): boolean {
  return paths.some((p) => value.startsWith(p, at) && !PATH_CHAR.test(value.charAt(at + p.length)));
}

/** Whether `value` names a repository path anywhere outside the agent's own working copy. */
function namesRepo(value: string, repoPaths: readonly string[], ownPaths: readonly string[]): boolean {
  for (const repo of repoPaths) {
    for (let at = value.indexOf(repo); at !== -1; at = value.indexOf(repo, at + 1)) {
      if (startsWithPath(value, at, [repo]) && !startsWithPath(value, at, ownPaths)) return true;
    }
  }
  return false;
}

/**
 * The environment an agent starts with: doki's own, minus everything that would tell the agent
 * where the source repository (and with it the reference solution) lives.
 */
export async function agentEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  repo: string,
  cwd: string,
): Promise<Record<string, string>> {
  const repoPaths = await withRealpath(repo);
  const ownPaths = await withRealpath(cwd);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || LAUNCH_VARIABLE.test(name) || name === 'PWD') continue;
    if (name === 'PATH') {
      const kept = value.split(delimiter).filter((entry) => !namesRepo(entry, repoPaths, ownPaths));
      env[name] = kept.join(delimiter);
      continue;
    }
    if (!namesRepo(value, repoPaths, ownPaths)) env[name] = value;
  }
  env.PWD = cwd;
  return env;
}

