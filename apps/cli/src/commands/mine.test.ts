import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

  it('verifies candidates when asked', async () => {
    const err: string[] = [];
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/add.cjs': 'module.exports = (a, b) => a - b;\n' } },
      {
        message: 'fix: add numbers correctly',
        files: {
          'src/add.cjs': 'module.exports = (a, b) => a + b;\n',
          'test/add.test.cjs': "if (require('../src/add.cjs')(1, 2) !== 3) process.exit(1);\n",
        },
      },
    ]);
    const out: string[] = [];
    await run(
      ['node', 'doki', 'mine', '--min-lines', '1', '--verify', '--test-command', 'node {files}', '--repeat', '2'],
      { io: { out: (l) => out.push(l), err: (l) => err.push(l), cwd: repo.path }, adapters: [fakeAdapter()] },
    );
    const text = out.join('\n');
    expect(text).toContain('Verified 1 candidates: 1 accepted, 0 rejected');
    expect(err.join('\n')).toMatch(/\[1\/1\] verifying [0-9a-f]{7}/);
  });

  it('shows why a candidate was rejected and where the full log is', async () => {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/add.cjs': 'module.exports = (a, b) => a - b;\n' } },
      {
        message: 'fix: add numbers correctly',
        files: {
          'src/add.cjs': 'module.exports = (a, b) => a + b;\n',
          'test/add.test.cjs': "if (require('../src/add.cjs')(1, 2) !== 3) process.exit(1);\n",
        },
      },
    ]);
    const head = await repo.git('rev-parse', 'HEAD');
    const out: string[] = [];
    const setup = 'for i in 1 2 3 4 5 6 7; do echo "step $i"; done; echo "ERR_NO_OFFLINE_TARBALL: not in store"; exit 1';
    await run(
      ['node', 'doki', 'mine', '--min-lines', '1', '--verify', '--test-command', 'node {files}', '--repeat', '1', '--setup', setup],
      { io: { out: (l) => out.push(l), err: () => {}, cwd: repo.path }, adapters: [fakeAdapter()] },
    );
    const text = out.join('\n');
    expect(text).toContain('rejected  setup-failed: setup command exited with 1');
    expect(text).toContain('| ERR_NO_OFFLINE_TARBALL: not in store');
    expect(text).toContain('| step 7');
    expect(text).not.toContain('| step 3');
    expect(text).toContain(`log: .doki/verify/${head}/setup.log`);
    expect(readFileSync(join(repo.path, '.doki', 'verify', head, 'setup.log'), 'utf8')).toContain('step 1');
  });

  it('takes limits from doki.config, overridden by flags, and hints at large commits', async () => {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/app.ts': lines(3) } },
      ...[1, 2, 3].map((i) => ({ message: `feat: large feature number ${i}`, files: { [`src/f${i}.ts`]: lines(400), [`src/f${i}.test.ts`]: lines(20) } })),
    ]);
    const mineHere = async (args: string[]) => {
      const out: string[] = [];
      await run(['node', 'doki', 'mine', ...args], { io: { out: (l) => out.push(l), err: () => {}, cwd: repo!.path }, adapters: [fakeAdapter()] });
      return out.join('\n');
    };
    const before = await mineHere([]);
    expect(before).toContain('Scanned 4 commits since 6m: 0 candidates, 4 excluded');
    expect(before).toContain('Hint: 3 commits were left out only for their size (420 lines, 2 files).');

    writeFileSync(join(repo.path, 'doki.config.json'), JSON.stringify({ mine: { since: '1y', maxLines: 500 } }));
    const configured = await mineHere([]);
    expect(configured).toContain('Scanned 4 commits since 1y: 3 candidates, 1 excluded');
    expect(configured).not.toContain('Hint:');
    expect(await mineHere(['--max-lines', '300', '--since', '2y'])).toContain('since 2y: 0 candidates');
  });

  it('limits commits to paths from flags or doki.config and verifies with per-package commands', async () => {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'web/src/add.cjs': 'module.exports = (a, b) => a - b;\n' } },
      {
        message: 'fix: add numbers correctly',
        files: {
          'web/src/add.cjs': 'module.exports = (a, b) => a + b;\n',
          'web/test/add.test.cjs': "if (require('../src/add.cjs')(1, 2) !== 3) process.exit(1);\n",
        },
      },
      { message: 'feat: server handles the sum', files: { 'server/sum.go': lines(10), 'server/sum_test.go': lines(10) } },
    ]);
    const mineHere = async (args: string[]) => {
      const out: string[] = [];
      await run(['node', 'doki', 'mine', '--min-lines', '1', ...args], {
        io: { out: (l) => out.push(l), err: () => {}, cwd: repo!.path },
        adapters: [fakeAdapter()],
      });
      return out.join('\n');
    };
    expect(await mineHere(['--exclude', 'server'])).toMatch(/out-of-scope +1/);
    const included = await mineHere(['--include', 'web', 'docs']);
    expect(included).toContain('1 candidates, 2 excluded');
    expect(included).toMatch(/Candidates:\n.*fix: add numbers correctly\n/);

    writeFileSync(
      join(repo.path, 'doki.config.json'),
      JSON.stringify({ testCommands: [{ match: 'web', command: 'node {files}' }], mine: { include: ['web/**'] } }),
    );
    const verified = await mineHere(['--verify', '--repeat', '1']);
    expect(verified).toContain('1 candidates, 2 excluded');
    expect(verified).toContain('Verified 1 candidates: 1 accepted, 0 rejected');
    // Flags replace the configured paths.
    expect(await mineHere(['--include', 'server'])).toMatch(/Candidates:\n.*feat: server handles the sum\n/);
  });

  it('requires a test command to verify', async () => {
    await expect(mine(['--verify'])).rejects.toMatchObject({ exitCode: 2 });
  });

  it('rejects invalid numbers', async () => {
    await expect(mine(['--max-lines', 'abc'])).rejects.toMatchObject({ code: 'commander.invalidArgument' });
    await expect(mine(['--repeat', '0'])).rejects.toMatchObject({ code: 'commander.invalidArgument' });
    await expect(mine(['--timeout', '0'])).rejects.toMatchObject({ code: 'commander.invalidArgument' });
  });
});
