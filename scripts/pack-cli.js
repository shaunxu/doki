#!/usr/bin/env node
// Packs the doki CLI into one npm tarball that installs on its own: the workspace packages it uses
// (@doki/core, adapters, report, schema) ride along as bundled dependencies, built output only.
// Run after `pnpm build` (`pnpm pack:cli` does both). Prints the tarball's path.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? join(root, 'dist'));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const rootPkg = readJson(join(root, 'package.json'));
const cliDir = join(root, 'apps', 'cli');
const cli = readJson(join(cliDir, 'package.json'));

/** Workspace packages by name, with their directories. */
const workspace = new Map();
for (const dir of ['packages/schema', 'packages/core', 'packages/report', 'packages/adapters/claude-code', 'packages/adapters/opencode']) {
  workspace.set(readJson(join(root, dir, 'package.json')).name, join(root, dir));
}

const isWorkspace = (spec) => typeof spec === 'string' && spec.startsWith('workspace:');
/** Every workspace package the CLI needs at run time, directly or not. */
const bundled = [];
const visit = (deps) => {
  for (const [name, spec] of Object.entries(deps ?? {})) {
    if (!isWorkspace(spec) || bundled.includes(name)) continue;
    if (!workspace.has(name)) throw new Error(`${name} is not a known workspace package`);
    bundled.push(name);
    visit(readJson(join(workspace.get(name), 'package.json')).dependencies);
  }
};
visit(cli.dependencies);

const resolveDeps = (deps) =>
  Object.fromEntries(
    Object.entries(deps ?? {}).map(([name, spec]) => [name, isWorkspace(spec) ? readJson(join(workspace.get(name), 'package.json')).version : spec]),
  );
/** Points exports at the built files only: the source condition is for development in this repository. */
const builtExports = (exports) =>
  Object.fromEntries(Object.entries(exports).map(([key, value]) => [key, { types: value.types, default: value.default }]));
const copyDist = (from, to) => {
  if (!existsSync(join(from, 'dist'))) throw new Error(`${from}/dist is missing: run pnpm build first`);
  cpSync(join(from, 'dist'), join(to, 'dist'), { recursive: true, filter: (path) => !path.endsWith('.tsbuildinfo') });
};

const stage = mkdtempSync(join(tmpdir(), 'doki-pack-'));
try {
  for (const name of bundled) {
    const dir = workspace.get(name);
    const pkg = readJson(join(dir, 'package.json'));
    const target = join(stage, 'node_modules', ...name.split('/'));
    mkdirSync(target, { recursive: true });
    copyDist(dir, target);
    const staged = { name, version: pkg.version, type: pkg.type, license: pkg.license, exports: builtExports(pkg.exports), files: ['dist'], dependencies: resolveDeps(pkg.dependencies) };
    writeFileSync(join(target, 'package.json'), `${JSON.stringify(staged, null, 2)}\n`);
  }
  copyDist(cliDir, stage);
  const { private: _private, devDependencies: _dev, scripts: _scripts, ...rest } = cli;
  const pkg = {
    ...rest,
    description: rootPkg.description,
    exports: builtExports(cli.exports),
    engines: rootPkg.engines,
    dependencies: resolveDeps(cli.dependencies),
    bundleDependencies: bundled,
  };
  writeFileSync(join(stage, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  for (const file of ['README.md', 'LICENSE']) cpSync(join(root, file), join(stage, file));
  mkdirSync(out, { recursive: true });
  const packed = execFileSync('npm', ['pack', '--json', '--pack-destination', out], { cwd: stage, encoding: 'utf8' });
  const [{ filename }] = JSON.parse(packed);
  process.stdout.write(`${join(out, filename)}\n`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
