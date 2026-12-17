import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';

// End-to-end: spawn the real CLI entry from source, exactly like `pnpm dev`.
const execFileAsync = promisify(execFile);
const bin = fileURLToPath(new URL('../src/bin.ts', import.meta.url));
const doki = (args: string[], cwd?: string) =>
  execFileAsync(process.execPath, ['--conditions=@doki/source', bin, ...args], { cwd });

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

  // Opt-in: checks the real hosts are installed (`pnpm test:agents`). Never calls a model.
  it.runIf(process.env.DOKI_TEST_AGENTS)('finds the real agent hosts', async () => {
    const { stdout } = await doki(['doctor', '--json']);
    const report = JSON.parse(stdout);
    for (const agent of report.agents) expect(agent).toMatchObject({ installed: true });
  });
});
