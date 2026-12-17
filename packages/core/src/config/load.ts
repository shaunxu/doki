import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateProjectConfig, type ProjectConfig } from '@doki/schema';

/** Accepted config file names at the repository root, in the order they are looked for. */
export const PROJECT_CONFIG_FILES = ['doki.config.ts', 'doki.config.mts', 'doki.config.js', 'doki.config.mjs', 'doki.config.json'] as const;

/** A config file that exists but cannot be used. */
export class ProjectConfigError extends Error {
  readonly file: string;
  constructor(file: string, message: string) {
    super(`${file}: ${message}`);
    this.name = 'ProjectConfigError';
    this.file = file;
  }
}

export interface LoadedProjectConfig {
  /** Absolute path of the file it came from. */
  path: string;
  config: ProjectConfig;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The config file of `repo`, if any. Throws when there are several, since which one wins would be a guess. */
export async function findProjectConfig(repo: string): Promise<string | undefined> {
  const found: string[] = [];
  for (const name of PROJECT_CONFIG_FILES) if (await isFile(join(repo, name))) found.push(name);
  if (found.length > 1) throw new ProjectConfigError(found[0]!, `found several config files (${found.join(', ')}); keep one`);
  return found[0] === undefined ? undefined : join(repo, found[0]);
}

/**
 * Loads and validates the project config. TypeScript configs rely on Node's built-in type stripping,
 * so they may use types but no TS-only runtime syntax (enums, namespaces). Returns undefined without a config file.
 */
export async function loadProjectConfig(repo: string): Promise<LoadedProjectConfig | undefined> {
  const path = await findProjectConfig(repo);
  if (!path) return undefined;
  const name = path.slice(repo.length + 1);
  let data: unknown;
  try {
    if (path.endsWith('.json')) {
      data = JSON.parse(await readFile(path, 'utf8'));
    } else {
      // Modules are cached per process: a long-running surface sees edits to a JS/TS config only after a restart.
      const module = (await import(pathToFileURL(path).href)) as { default?: unknown };
      if (!('default' in module)) throw new Error('needs a default export: export default { ... }');
      data = module.default;
    }
  } catch (error) {
    throw new ProjectConfigError(name, (error as Error).message);
  }
  const result = validateProjectConfig(data);
  if (!result.ok) {
    throw new ProjectConfigError(name, result.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; '));
  }
  return { path, config: result.value };
}
