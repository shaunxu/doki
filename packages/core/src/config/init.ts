import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectAgent } from '@doki/schema';
import { isGitRepo } from '../git/git.ts';
import { DOKI_DIR } from '../ledger/paths.ts';
import { findProjectConfig } from './load.ts';

/** Local data that should stay out of git. `suites/` and `configs/` are left for the user to commit. */
export const GITIGNORE_ENTRIES = [
  '.doki/runs/',
  '.doki/baselines/',
  '.doki/candidates.json',
  '.doki/verify/',
  '.doki/draft.json',
  '.doki/report.html',
] as const;

export interface InitOptions {
  /** Agent configs to put in a new config file, typically one per installed host. */
  agents?: readonly ProjectAgent[];
}

export interface InitResult {
  /** Absolute path of the config file (new or existing). */
  configFile: string;
  /** False when a config file already existed and was left untouched. */
  configCreated: boolean;
  /** The workspace found when the config was created; its template runs tests per package. */
  workspace?: Workspace;
  gitignore: {
    path: string;
    status: 'created' | 'updated' | 'unchanged';
    added: string[];
  };
}

/** A JavaScript monorepo: the package manager and the package directory globs it declares. */
export interface Workspace {
  manager: 'pnpm' | 'yarn' | 'npm';
  packages: string[];
}

interface Guess {
  testCommand?: string;
  setupCommand?: string;
  workspace?: Workspace;
}

/** Package globs from `pnpm-workspace.yaml` (its `packages:` list, read line by line) or `workspaces` in package.json. */
async function readWorkspacePackages(repo: string, pkg: { workspaces?: unknown }): Promise<string[] | undefined> {
  const yaml = join(repo, 'pnpm-workspace.yaml');
  if (existsSync(yaml)) {
    const packages: string[] = [];
    let inList = false;
    for (const line of (await readFile(yaml, 'utf8')).split(/\r?\n/)) {
      if (/^packages\s*:/.test(line)) inList = true;
      else if (/^\S/.test(line)) inList = false;
      else if (inList) {
        const item = /^\s*-\s*['"]?([^'"#\s]+)['"]?/.exec(line)?.[1];
        if (item && !item.startsWith('!')) packages.push(item);
      }
    }
    return packages;
  }
  const ws = pkg.workspaces;
  const list = Array.isArray(ws) ? ws : typeof ws === 'object' && ws !== null && Array.isArray((ws as { packages?: unknown }).packages) ? (ws as { packages: unknown[] }).packages : undefined;
  return list?.filter((p): p is string => typeof p === 'string' && !p.startsWith('!'));
}

/** Best-effort test and setup commands from the files at the repository root. */
export async function guessCommands(repo: string): Promise<Guess> {
  const has = (name: string) => existsSync(join(repo, name));
  if (has('package.json')) {
    let pkg: { scripts?: Record<string, string>; workspaces?: unknown } = {};
    try {
      pkg = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')) as typeof pkg;
    } catch {
      // Unreadable package.json: no guess.
    }
    const hasTest = typeof pkg.scripts?.test === 'string';
    const pm = has('pnpm-lock.yaml') || has('pnpm-workspace.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
    const setupCommand = { pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --frozen-lockfile', npm: has('package-lock.json') ? 'npm ci' : 'npm install' }[pm];
    const packages = await readWorkspacePackages(repo, pkg);
    // In a monorepo the root test script rarely takes file paths: run each package's own script instead.
    if (packages && packages.length > 0) return { setupCommand, workspace: { manager: pm, packages } };
    if (!hasTest) return { setupCommand };
    return { testCommand: pm === 'npm' ? 'npm test -- {files}' : `${pm} test {files}`, setupCommand };
  }
  if (has('pyproject.toml') || has('pytest.ini') || has('setup.py')) return { testCommand: 'pytest {files}' };
  if (has('go.mod')) return { testCommand: 'go test ./...' };
  if (has('Cargo.toml')) return { testCommand: 'cargo test' };
  return {};
}

const literal = (value: string) => JSON.stringify(value);

/** Runs the test script of the package in the current directory with extra file arguments. */
const packageTest = (manager: Workspace['manager']) => (manager === 'npm' ? 'npm test -- {files}' : `${manager} test {files}`);

/** The `doki.config.ts` written by `doki init`. Plain object, no imports, so it loads without doki installed locally. */
export function renderConfigTemplate(guess: Guess, agents: readonly ProjectAgent[]): string {
  const line = (key: string, value: string | undefined, example: string) =>
    value === undefined ? `  // ${key}: ${literal(example)},` : `  ${key}: ${literal(value)},`;
  const testLines = guess.workspace
    ? [
        `  // ${guess.workspace.manager} workspace: test files under a package directory run there with its test script,`,
        '  // {files} relative to the package. Check each command; exit code 125 from one means "cannot run here".',
        '  // Packages whose tests cannot run on this machine can be left out with mine.exclude.',
        '  testCommands: [',
        ...guess.workspace.packages.map((p) => `    { match: ${literal(p)}, command: ${literal(packageTest(guess.workspace!.manager))} },`),
        '  ],',
        "  // Test files outside every package use testCommand.",
        line('testCommand', undefined, 'npm test -- {files}'),
      ]
    : ["  // Shell command that runs tests; {files} expands to a task's test files.", line('testCommand', guess.testCommand, 'npm test -- {files}')];
  const agentLines = agents.length
    ? agents.map((a) => {
        const fields = [`id: ${literal(a.id)}`, `adapter: ${literal(a.adapter)}`];
        if (a.model) fields.push(`model: ${literal(a.model)}`);
        return `    { ${fields.join(', ')} },`;
      })
    : [`    // { id: "my-agent", adapter: "claude-code", model: "claude-sonnet-5-5" },`];
  return [
    '// Doki project settings. Every field is optional; command-line flags override them.',
    'export default {',
    ...testLines,
    '  // Run in every fresh checkout before tests or the agent.',
    line('setupCommand', guess.setupCommand, 'npm ci'),
    '  // Optional checks after the agent: a failing build, or broken existing tests, fail the run.',
    '  // buildCommand: "npm run build",',
    '  // regressionCommand: "npm test",',
    '  // Attempts per task for doki run.',
    '  repeat: 3,',
    '  // Time limits in minutes.',
    '  timeouts: { agent: 30, test: 10, setup: 15 },',
    '  // Which commits doki mine keeps (defaults shown); sizes count lines and files in source and tests.',
    '  // mine: { since: "6m", minLines: 10, maxLines: 300, minFiles: 1, maxFiles: 8 },',
    '  // Limit tasks to some paths: mine: { include: ["packages/**"], exclude: ["packages/server/**"] },',
    '  // Agent configs to compare: doki run --suite <name> --config <id>.',
    '  // Fields: id, adapter, model, params (host-specific options).',
    '  agents: [',
    ...agentLines,
    '  ],',
    '};',
    '',
  ].join('\n');
}

/**
 * Whether a `.ts` file at the root is loaded as ESM. Otherwise Node warns about the module type
 * on every load, so `init` writes `.mts`, which is always ESM.
 */
async function isEsmPackage(repo: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')) as { type?: unknown };
    return pkg.type === 'module';
  } catch {
    return false;
  }
}

function ignoresWholeDir(lines: readonly string[]): boolean {
  return lines.some((l) => ['.doki', '.doki/', '/.doki', '/.doki/'].includes(l));
}

async function updateGitignore(repo: string): Promise<InitResult['gitignore']> {
  const path = join(repo, '.gitignore');
  const existing = existsSync(path) ? await readFile(path, 'utf8') : undefined;
  const lines = (existing ?? '').split(/\r?\n/).map((l) => l.trim());
  if (ignoresWholeDir(lines)) return { path, status: 'unchanged', added: [] };
  const present = new Set(lines.map((l) => l.replace(/^\//, '')));
  const added = GITIGNORE_ENTRIES.filter((e) => !present.has(e));
  if (added.length === 0) return { path, status: 'unchanged', added: [] };
  const prefix = existing === undefined || existing === '' ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  await writeFile(path, `${existing ?? ''}${prefix}# doki: local evaluation data\n${added.join('\n')}\n`);
  return { path, status: existing === undefined ? 'created' : 'updated', added };
}

/**
 * Prepares a repository for doki: creates `.doki/`, writes `doki.config.ts` (`.mts` unless the root
 * package.json says `"type": "module"`) unless a config file exists,
 * and adds doki's local data to `.gitignore`. Safe to run again: nothing existing is overwritten.
 */
export async function initProject(repo: string, options: InitOptions = {}): Promise<InitResult> {
  if (!(await isGitRepo(repo))) throw new Error(`${repo} is not a git repository`);
  await mkdir(join(repo, DOKI_DIR), { recursive: true });

  let configFile = await findProjectConfig(repo);
  const configCreated = configFile === undefined;
  if (!configFile) {
    configFile = join(repo, (await isEsmPackage(repo)) ? 'doki.config.ts' : 'doki.config.mts');
    const guess = await guessCommands(repo);
    await writeFile(configFile, renderConfigTemplate(guess, options.agents ?? []), { flag: 'wx' });
    return { configFile, configCreated, ...(guess.workspace ? { workspace: guess.workspace } : {}), gitignore: await updateGitignore(repo) };
  }
  return { configFile, configCreated, gitignore: await updateGitignore(repo) };
}
