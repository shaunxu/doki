#!/usr/bin/env node
// Installs a packed doki tarball into an empty prefix, as a user would, and runs it against a fresh
// git repository: --version, doctor, init, doctor again. Fails on any error.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tarball = process.argv[2];
if (!tarball) throw new Error('usage: node scripts/smoke-cli-package.js <doki-tarball.tgz>');
const scratch = mkdtempSync(join(tmpdir(), 'doki-smoke-'));
const run = (command, args, cwd = scratch) => {
  const output = execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  process.stdout.write(`$ ${[command, ...args].join(' ')}\n${output}`);
  return output;
};
const expectIn = (output, text) => {
  if (!output.includes(text)) throw new Error(`expected the output to contain "${text}"`);
};
try {
  const prefix = join(scratch, 'prefix');
  run('npm', ['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', resolve(tarball)]);
  const doki = join(prefix, process.platform === 'win32' ? 'doki.cmd' : join('bin', 'doki'));

  expectIn(run(doki, ['--version']), '.');
  const repo = join(scratch, 'repo');
  run('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'README.md'), 'smoke\n');
  const git = (...args) => run('git', ['-c', 'user.name=doki', '-c', 'user.email=doki@example.invalid', ...args], repo);
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  expectIn(run(doki, ['doctor'], repo), 'next   doki init');
  run(doki, ['init'], repo);
  expectIn(run(doki, ['doctor'], repo), 'next   doki mine --verify');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
