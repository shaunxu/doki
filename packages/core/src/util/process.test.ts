import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTempDir } from '@doki/testkit';
import { fillTestCommand, runCommand, runShell, shellQuote } from './process.ts';

describe('runShell', () => {
  it('captures exit code and output', async () => {
    const result = await runShell('echo out; echo err >&2; exit 3', { cwd: '.' });
    expect(result).toMatchObject({ exitCode: 3, timedOut: false });
    expect(result.output).toContain('out');
    expect(result.output).toContain('err');
  });

  it('kills the whole process group on timeout', async () => {
    const result = await runShell('sleep 5 & sleep 5; wait', { cwd: '.', timeoutMs: 200 });
    expect(result).toMatchObject({ exitCode: null, timedOut: true });
    expect(result.durationMs).toBeLessThan(3000);
  });

  it('stops on abort', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const result = await runShell('sleep 5', { cwd: '.', signal: controller.signal });
    expect(result.exitCode).toBeNull();
    expect(result.timedOut).toBe(false);
  });

  it('runs executables without a shell and saves the full output', async () => {
    const dir = await createTempDir();
    try {
      const outputFile = join(dir.path, 'out.log');
      const result = await runCommand(process.execPath, ['-e', 'console.log(process.argv[1])', '$HOME; echo hi'], {
        cwd: dir.path,
        outputFile,
        maxOutput: 5,
      });
      expect(result.exitCode).toBe(0);
      expect(await readFile(outputFile, 'utf8')).toBe('$HOME; echo hi\n');
    } finally {
      await dir.cleanup();
    }
  });

  it('rejects when the executable is missing', async () => {
    await expect(runCommand('doki-no-such-binary', [], { cwd: '.' })).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps only the tail of long output', async () => {
    const result = await runShell('for i in $(seq 1 2000); do echo line$i; done', { cwd: '.', maxOutput: 100 });
    expect(result.output.length).toBeLessThanOrEqual(100);
    expect(result.output).toContain('line2000');
  });
});

describe('runCommand: stopWhen', () => {
  const lingering = 'echo working; echo DONE; sleep 5';

  it('kills a process that keeps running after the done line, once the grace period is over', async () => {
    const result = await runShell(lingering, { cwd: '.', stopWhen: (line) => line === 'DONE', stopGraceMs: 100, timeoutMs: 4000 });
    expect(result).toMatchObject({ exitCode: null, timedOut: false, stopped: true });
    expect(result.doneAtMs).toBeLessThan(result.durationMs);
    expect(result.durationMs).toBeLessThan(3000);
  });

  it('lets a process that exits within the grace period finish normally', async () => {
    const result = await runShell('echo DONE; sleep 0.1; exit 4', { cwd: '.', stopWhen: (line) => line === 'DONE', stopGraceMs: 3000 });
    expect(result).toMatchObject({ exitCode: 4, timedOut: false, stopped: false });
    expect(result.doneAtMs).toBeDefined();
  });

  it('finds the line when it arrives in pieces, on stderr too', async () => {
    const split = "printf 'DO' >&2; sleep 0.1; printf 'NE\\nrest' >&2; sleep 5";
    const result = await runShell(split, { cwd: '.', stopWhen: (line) => line === 'DONE', stopGraceMs: 50, timeoutMs: 4000 });
    expect(result.stopped).toBe(true);
  });

  it('counts a time limit reached during the grace period as stopped, not timed out', async () => {
    const result = await runShell(lingering, { cwd: '.', stopWhen: (line) => line === 'DONE', stopGraceMs: 10_000, timeoutMs: 300 });
    expect(result).toMatchObject({ timedOut: false, stopped: true });
  });

  it('still times out when the done line never comes', async () => {
    const result = await runShell('echo working; sleep 5', { cwd: '.', stopWhen: (line) => line === 'DONE', timeoutMs: 200 });
    expect(result).toMatchObject({ timedOut: true, stopped: false });
    expect(result.doneAtMs).toBeUndefined();
  });
});

describe('test command templates', () => {
  it('quotes paths for sh', () => {
    expect(shellQuote('src/a.test.ts')).toBe('src/a.test.ts');
    expect(shellQuote("it's here.ts")).toBe(`'it'\\''s here.ts'`);
  });

  it('fills {files}', () => {
    expect(fillTestCommand('vitest run {files}', ['a.test.ts', 'b c.test.ts'])).toBe("vitest run a.test.ts 'b c.test.ts'");
    expect(fillTestCommand('npm test', ['a.test.ts'])).toBe('npm test');
  });
});
