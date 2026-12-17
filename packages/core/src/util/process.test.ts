import { describe, expect, it } from 'vitest';
import { fillTestCommand, runShell, shellQuote } from './process.ts';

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

  it('keeps only the tail of long output', async () => {
    const result = await runShell('for i in $(seq 1 2000); do echo line$i; done', { cwd: '.', maxOutput: 100 });
    expect(result.output.length).toBeLessThanOrEqual(100);
    expect(result.output).toContain('line2000');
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
