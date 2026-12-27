import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';

// End-to-end: spawn the real CLI entry from source, exactly like `pnpm dev`.
const execFileAsync = promisify(execFile);
const bin = fileURLToPath(new URL('../src/bin.ts', import.meta.url));
const doki = (args: string[], cwd?: string) =>
  execFileAsync(process.execPath, ['--conditions=@doki/source', bin, ...args], { cwd });

/** Runs doki with one output already closed by its reader; resolves the exit code and what the other one received. */
const dokiWithClosed = (closed: 'stdout' | 'stderr', args: string[], cwd: string) =>
  new Promise<{ code: number | null; other: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--conditions=@doki/source', bin, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    child[closed].destroy();
    let other = '';
    child[closed === 'stdout' ? 'stderr' : 'stdout'].on('data', (chunk) => (other += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, other }));
  });

describe('doki CLI (e2e)', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  it('prints its version', async () => {
    const { stdout } = await doki(['--version']);
    expect(stdout.trim()).toBe('0.0.0');
  });

  it('exits non-zero on a usage error', async () => {
    await expect(doki(['mine', '--max-lines', 'abc'])).rejects.toMatchObject({ code: 1 });
  });

  it('runs doctor against a real repository', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'a.txt': 'a' } }]);
    const { stdout } = await doki(['doctor', '--json'], repo.path);
    const report = JSON.parse(stdout);
    expect(report.repo.isGitRepo).toBe(true);
    expect(report.agents.map((a: { id: string }) => a.id)).toEqual(['claude-code', 'opencode']);
  });

  it('initializes a repository and loads the generated TypeScript config', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'package.json': '{"type":"module","scripts":{"test":"node --test"}}' } }]);
    const { stdout } = await doki(['init'], repo.path);
    expect(stdout).toContain('Created doki.config.ts');
    expect(stdout).toContain('Created .gitignore');
    // The generated config must load under plain Node (type stripping), as the real CLI does.
    const loaded = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', "const m = await import(process.argv[1]); console.log(JSON.stringify(m.default))", join(repo.path, 'doki.config.ts')],
    );
    expect(loaded.stderr).toBe('');
    expect(JSON.parse(loaded.stdout)).toMatchObject({ testCommand: 'npm test -- {files}', setupCommand: 'npm install', repeat: 3 });
    expect((await doki(['init'], repo.path)).stdout).toContain('Kept existing doki.config.ts');
  });

  it('finishes its work and keeps its exit code when the output pipe is closed', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'package.json': '{"type":"module"}' } }]);
    // Several lines of output, each written to the closed pipe.
    expect(await dokiWithClosed('stdout', ['init'], repo.path)).toEqual({ code: 0, other: '' });
    expect(existsSync(join(repo.path, '.gitignore'))).toBe(true);
    expect(await dokiWithClosed('stdout', ['doctor'], repo.path)).toEqual({ code: 0, other: '' });
    // A crash would exit with 1.
    expect(await dokiWithClosed('stderr', ['report', '--against', 'r1'], repo.path)).toEqual({ code: 2, other: '' });
  });

  // Opt-in: checks the real hosts are installed (`pnpm test:agents`). Never calls a model.
  it.runIf(process.env.DOKI_TEST_AGENTS)('finds the real agent hosts', async () => {
    const { stdout } = await doki(['doctor', '--json']);
    const report = JSON.parse(stdout);
    for (const agent of report.agents) expect(agent).toMatchObject({ installed: true });
  });
});
