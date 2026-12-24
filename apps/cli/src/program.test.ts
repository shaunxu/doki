import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import type { Sandbox } from '@doki/core';
import { run } from './program.ts';

const sandbox = (kind: string, autoOn: string[], available: boolean): Sandbox => ({
  kind,
  autoOn,
  check: async () => (available ? { available: true } : { available: false, reason: 'not installed', hint: 'apt install it' }),
  workdir: (checkout) => checkout,
  wrap: (command, spec) => ({ command: command.command, args: [...command.args], cwd: spec.checkout, env: { ...spec.env } }),
});

describe('doki doctor', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function doctor(args: string[], sandboxes: readonly Sandbox[] = []) {
    repo = await createTempRepo([{ message: 'init', files: { 'a.txt': 'a' } }]);
    const out: string[] = [];
    await run(['node', 'doki', 'doctor', ...args], {
      io: { out: (l) => out.push(l), err: () => {}, cwd: repo.path },
      adapters: [fakeAdapter()],
      sandboxes,
    });
    return out.join('\n');
  }

  it('prints a JSON report', async () => {
    const report = JSON.parse(await doctor(['--json']));
    expect(report.repo.isGitRepo).toBe(true);
    expect(report.agents).toEqual([expect.objectContaining({ id: 'fake', installed: true })]);
  });

  it('prints a human-readable report', async () => {
    const text = await doctor([]);
    expect(text).toContain('git ✓');
    expect(text).toMatch(/agent {2}Fake Agent +✓/);
    expect(text).toContain('sandbox none available yet');
    // A fresh repository: the next step is to set doki up.
    expect(text).toMatch(/^next +doki init/m);
  });

  it('points at the ledger, not doki.config, when a ledger file is broken', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'a.txt': 'a', '.doki/suites/bugfix/v1.json': '{"name": "bugfix"}' } }]);
    const out: string[] = [];
    await run(['node', 'doki', 'doctor', '--json'], { io: { out: (l) => out.push(l), err: () => {}, cwd: repo.path }, adapters: [fakeAdapter()], sandboxes: [] });
    const next: string[] = JSON.parse(out.join('\n')).next;
    expect(next).toEqual([expect.stringMatching(/^fix the ledger in \.doki\/: .*v1\.json/)]);
  });

  it('checks the work directory, from doki.config when set', async () => {
    const report = JSON.parse(await doctor(['--json']));
    expect(report.workDir).toMatchObject({ path: tmpdir(), exists: true });
    expect(await doctor([])).toMatch(/^workdir /m);

    writeFileSync(join(repo!.path, 'doki.config.json'), JSON.stringify({ workDir: 'tmp' }));
    const out: string[] = [];
    await run(['node', 'doki', 'doctor'], { io: { out: (l) => out.push(l), err: () => {}, cwd: repo!.path }, adapters: [fakeAdapter()], sandboxes: [] });
    expect(out.join('\n')).toMatch(/^workdir \? {2}! workDir "tmp" is inside the repository/m);
  });

  it('includes the next steps in the JSON report', async () => {
    const report = JSON.parse(await doctor(['--json']));
    expect(report.next).toEqual([expect.stringMatching(/^doki init/)]);
  });

  it('shows which sandboxes work here and which one auto picks', async () => {
    const text = await doctor([], [sandbox('box', [process.platform], true), sandbox('other', [], false)]);
    expect(text).toMatch(/sandbox box +✓ {2}\(auto\)/);
    expect(text).toMatch(/sandbox other +✗ {2}not installed: apt install it/);
    const report = JSON.parse(await doctor(['--json'], [sandbox('box', [], true)]));
    expect(report.sandboxes).toEqual([{ kind: 'box', autoOn: [], check: { available: true } }]);
  });
});
