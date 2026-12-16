import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import { run } from './program.ts';

describe('doki doctor', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function doctor(args: string[]) {
    repo = await createTempRepo([{ message: 'init', files: { 'a.txt': 'a' } }]);
    const out: string[] = [];
    await run(['node', 'doki', 'doctor', ...args], {
      io: { out: (l) => out.push(l), err: () => {}, cwd: repo.path },
      adapters: [fakeAdapter()],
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
  });
});
