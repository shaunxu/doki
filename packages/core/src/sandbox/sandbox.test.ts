import { describe, expect, it } from 'vitest';
import { checkSandboxes, noSandbox, resolveSandbox, type Sandbox, type SandboxCheck } from './sandbox.ts';

const fake = (kind: string, autoOn: string[], check: SandboxCheck): Sandbox => ({
  kind,
  autoOn,
  check: async () => check,
  workdir: (checkout) => checkout,
  wrap: (command, spec) => ({ command: command.command, args: [...command.args], cwd: spec.checkout, env: { ...spec.env } }),
});
const works = { available: true } as const;
const missing = { available: false, reason: 'not installed', hint: 'install it' } as const;

describe('resolveSandbox', () => {
  it('runs without a sandbox only when asked to', async () => {
    expect(await resolveSandbox('none', [fake('a', ['linux'], works)], 'linux')).toBe(noSandbox);
  });

  it('picks the first sandbox for this platform that works here', async () => {
    const mac = fake('mac', ['darwin'], works);
    const broken = fake('broken', ['linux'], missing);
    const linux = fake('linux', ['linux'], works);
    expect((await resolveSandbox('auto', [mac, broken, linux], 'linux')).kind).toBe('linux');
    expect((await resolveSandbox('auto', [mac, broken, linux], 'darwin')).kind).toBe('mac');
  });

  it('never falls back to no sandbox on its own', async () => {
    await expect(resolveSandbox('auto', [fake('broken', ['linux'], missing)], 'linux')).rejects.toThrow(
      'sandbox "broken" cannot run here: not installed (install it); or run with --sandbox none',
    );
    await expect(resolveSandbox('auto', [fake('mac', ['darwin'], works)], 'linux')).rejects.toThrow(
      'no sandbox is available for linux yet; run with --sandbox none',
    );
    await expect(resolveSandbox('auto', [], 'linux')).rejects.toThrow('--sandbox none');
  });

  it('uses a named sandbox wherever it works, even if auto would not pick it', async () => {
    expect((await resolveSandbox('box', [fake('box', [], works)], 'linux')).kind).toBe('box');
    await expect(resolveSandbox('box', [fake('box', [], missing)], 'linux')).rejects.toThrow('sandbox "box" cannot run here: not installed');
    await expect(resolveSandbox('nope', [fake('box', [], works)], 'linux')).rejects.toThrow(
      'unknown sandbox "nope"; available: auto, box, none',
    );
  });
});

describe('checkSandboxes', () => {
  it('reports what each sandbox needs', async () => {
    expect(await checkSandboxes([fake('a', ['linux'], works), fake('b', [], missing)])).toEqual([
      { kind: 'a', autoOn: ['linux'], check: works },
      { kind: 'b', autoOn: [], check: missing },
    ]);
  });
});
