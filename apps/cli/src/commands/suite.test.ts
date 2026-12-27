import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import { run } from '../program.ts';

const addV1 = 'module.exports = (a, b) => a - b;\n';
const addV2 = 'module.exports = (a, b) => a + b;\n';
const addTest = "if (require('../src/add.cjs')(1, 2) !== 3) process.exit(1);\n";

describe('doki suite', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function doki(args: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    let error: unknown;
    try {
      await run(['node', 'doki', ...args], {
        io: { out: (l) => out.push(l), err: (l) => err.push(l), cwd: repo!.path },
        adapters: [fakeAdapter()],
      });
    } catch (e) {
      error = e;
    }
    return { out: out.join('\n'), err: err.join('\n'), error };
  }

  async function setup() {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/add.cjs': addV1 } },
      { message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } },
    ]);
    const mined = await doki(['mine', '--min-lines', '1', '--verify', '--test-command', 'node {files}', '--repeat', '1']);
    expect(mined.err).toContain('Saved 1 verified candidates');
    return repo;
  }

  it('goes from verified candidates to a saved, versioned suite', async () => {
    const r = await setup();
    const drafted = await doki(['suite', 'draft', '--size', '5']);
    expect(drafted.out).toContain('Drafted 1 of 1 verified candidates');
    expect(drafted.out).toMatch(/1\. ! add-numbers-correctly-[0-9a-f]{7} {2}bugfix \/ easy \/ src/);
    expect(drafted.out).toContain('prompt is still the generated draft');

    expect((await doki(['suite', 'save', 'math'])).out).toBe('Saved math@v1 (1 tasks)');
    expect((await doki(['suite', 'save', 'math'])).out).toBe('math@v1 already has these tasks; nothing saved');

    const path = join(r.path, '.doki', 'draft.json');
    const draft = JSON.parse(await readFile(path, 'utf8'));
    draft.entries[0].task.prompt = 'Adding two numbers gives the wrong result. Make addition correct.';
    draft.entries[0].task.interface = [{ path: 'src/add.cjs', declarations: ['module.exports = (a, b) =>'] }];
    draft.entries[0].task.supportFiles = ['test/fixtures/sums.json'];
    await writeFile(path, JSON.stringify(draft));
    const review = await doki(['suite', 'review']);
    expect(review.out).toContain('interface: src/add.cjs, 1 declaration');
    expect(review.out).toContain('test data: test/fixtures/sums.json');
    expect(review.out).toContain('1 tasks, 0 errors, 0 warnings');
    expect((await doki(['suite', 'save', 'math'])).out).toBe('Saved math@v2 (1 tasks)');
    expect((await doki(['suite', 'list'])).out).toMatch(/^math@v2 +1 tasks  \d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})? \(UTC.*\)$/m);
  });

  it('takes the test command from doki.config', async () => {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/add.cjs': addV1 } },
      { message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } },
    ]);
    const head = await repo.git('rev-parse', 'HEAD');
    const addArgs = ['suite', 'add', '--commit', head, '--prompt', 'Adding two numbers gives the wrong result.', '--test', 'test/add.test.cjs'];
    expect((await doki(['mine', '--verify'])).error).toMatchObject({ exitCode: 2 });
    expect((await doki(addArgs)).error).toMatchObject({ exitCode: 2 });

    await writeFile(join(repo.path, 'doki.config.json'), JSON.stringify({ testCommand: 'node {files}' }));
    expect((await doki(['mine', '--min-lines', '1', '--verify', '--repeat', '1'])).err).toContain('Saved 1 verified candidates');
    expect((await doki(addArgs)).out).toMatch(/^Added /);
    const draft = JSON.parse(await readFile(join(repo.path, '.doki', 'draft.json'), 'utf8'));
    expect(draft.entries.at(-1).task.testCommand).toBe('node test/add.test.cjs');

    await writeFile(join(repo.path, 'doki.config.json'), JSON.stringify({ testCommands: [{ match: 'web', command: 'node {files}' }] }));
    expect((await doki(addArgs)).error).toMatchObject({ exitCode: 2 });
    await writeFile(join(repo.path, 'doki.config.json'), JSON.stringify({ testCommands: [{ match: 'test', command: 'node {files}' }] }));
    expect((await doki([...addArgs, '--id', 'by-dir'])).out).toMatch(/^Added by-dir/);
    const updated = JSON.parse(await readFile(join(repo.path, '.doki', 'draft.json'), 'utf8'));
    expect(updated.entries.at(-1).task.testCommand).toBe('(cd test && node add.test.cjs)');
  });

  it('refuses leaking prompts and broken drafts', async () => {
    const r = await setup();
    await doki(['suite', 'draft']);
    expect((await doki(['suite', 'draft'])).error).toBeInstanceOf(Error);
    expect((await doki(['suite', 'draft', '--replace'])).out).toContain('Drafted 1 of 1');
    const path = join(r.path, '.doki', 'draft.json');
    const draft = JSON.parse(await readFile(path, 'utf8'));
    draft.entries[0].task.prompt = 'Fix the bug in src/add.cjs so the sum is right.';
    await writeFile(path, JSON.stringify(draft));
    const leaked = await doki(['suite', 'save', 'math']);
    expect(leaked.error).toMatchObject({ exitCode: 1 });
    expect(leaked.err).toContain('may leak the answer');
    expect(leaked.out).toContain('> Fix the bug in src/add.cjs so the sum is right.');
    expect((await doki(['suite', 'save', 'math', '--force'])).out).toBe('Saved math@v1 (1 tasks)');

    draft.entries[0].task.type = 'chore';
    await writeFile(path, JSON.stringify(draft));
    const review = await doki(['suite', 'review']);
    expect(review.error).toMatchObject({ exitCode: 1 });
    expect(review.out).toContain('✗ task.type: expected one of');
  });

  it('adds a task by hand', async () => {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/add.cjs': addV1 } },
      { message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } },
    ]);
    const added = await doki([
      'suite', 'add', '--commit', 'HEAD', '--test', 'test/add.test.cjs', '--test-command', 'node {files}',
      '--prompt', 'Adding two numbers gives the wrong result. Make addition correct.', '--difficulty', 'medium',
    ]);
    expect(added.out).toMatch(/^Added add-numbers-correctly-[0-9a-f]{7} to the draft$/);
    const draft = JSON.parse(await readFile(join(repo.path, '.doki', 'draft.json'), 'utf8'));
    expect(draft.entries[0].task).toMatchObject({ difficulty: 'medium', testCommand: 'node test/add.test.cjs' });

    const bad = await doki(['suite', 'add', '--commit', 'HEAD', '--test', 'x', '--test-command', 'x', '--prompt', 'x', '--type', 'chore']);
    expect(bad.error).toMatchObject({ code: 'commander.invalidArgument' });
  });

  it('lists nothing before the first save', async () => {
    repo = await createTempRepo([{ message: 'init', files: { a: 'a' } }]);
    expect((await doki(['suite', 'list'])).out).toContain('No suites yet');
  });
});
