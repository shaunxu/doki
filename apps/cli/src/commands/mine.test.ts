import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import { run } from '../program.ts';

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';

describe('doki mine', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function mine(args: string[]) {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/app.ts': lines(3) } },
      { message: 'fix(auth): trim usernames before lookup', files: { 'src/auth.ts': lines(20), 'src/auth.test.ts': lines(10) } },
      { message: 'feat: add search without tests', files: { 'src/search.ts': lines(20) } },
    ]);
    const out: string[] = [];
    await run(['node', 'doki', 'mine', ...args], {
      io: { out: (l) => out.push(l), err: () => {}, cwd: repo.path },
      adapters: [fakeAdapter()],
    });
    return out.join('\n');
  }

  it('lists candidates and summarises exclusions', async () => {
    const text = await mine([]);
    expect(text).toContain('Scanned 3 commits since 6m: 1 candidates, 2 excluded');
    expect(text).toMatch(/bugfix +easy +30 lines, 2 files +fix\(auth\): trim usernames before lookup/);
    expect(text).toMatch(/no-tests +2/);
    expect(text).toContain('Run with --all');
  });

  it('explains each excluded commit with --all', async () => {
    const text = await mine(['--all']);
    expect(text).toContain('- no-tests: no test files changed');
    expect(text).toContain('- root-commit:');
  });

  it('prints JSON and applies thresholds', async () => {
    const result = JSON.parse(await mine(['--json', '--max-lines', '20']));
    expect(result.scanned).toBe(3);
    const fix = result.candidates.find((c: { subject: string }) => c.subject.startsWith('fix(auth)'));
    expect(fix.excluded.map((e: { reason: string }) => e.reason)).toEqual(['too-large']);
  });

  it('rejects invalid numbers', async () => {
    await expect(mine(['--max-lines', 'abc'])).rejects.toMatchObject({ code: 'commander.invalidArgument' });
  });
});
