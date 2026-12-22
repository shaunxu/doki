import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@doki/schema';
import { createTempRepo, fakeAdapter, type TempRepo, passThroughSandbox } from '@doki/testkit';
import { run } from '../program.ts';

const addV1 = 'module.exports = (a, b) => a - b;\n';
const addV2 = 'module.exports = (a, b) => a + b;\n';
const addTest = "if (require('../src/add.cjs')(1, 2) !== 3) process.exit(1);\n";
const fixes: AgentAdapter = fakeAdapter({
  buildInvocation: ({ cwd }) => ({
    command: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync('src/add.cjs', ${JSON.stringify(addV2)})`],
    cwd,
  }),
});

describe('doki report', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function doki(args: string[]) {
    const out: string[] = [];
    const opened: string[] = [];
    await run(['node', 'doki', ...args], {
      io: { out: (l) => out.push(l), err: () => {}, cwd: repo!.path, open: (p) => opened.push(p) },
      adapters: [fixes], sandboxes: [passThroughSandbox()],
    });
    return { out: out.join('\n'), opened };
  }

  it('writes a static report of every config and can open it', async () => {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/add.cjs': addV1 } },
      { message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } },
    ]);
    expect((await doki(['report'])).out).toBe('Wrote .doki/report.html (0 suite version(s), 0 config(s))');

    await doki(['mine', '--min-lines', '1', '--verify', '--test-command', 'node {files}', '--repeat', '1']);
    await doki(['suite', 'draft']);
    await doki(['suite', 'save', 'math']);
    writeFileSync(join(repo.path, 'doki.config.json'), JSON.stringify({ repeat: 1, agents: [{ id: 'a', adapter: 'fake' }, { id: 'b', adapter: 'fake', model: 'm' }] }));
    await doki(['run', '--suite', 'math', '--config', 'a']);
    await doki(['run', '--suite', 'math', '--config', 'b']);

    const result = await doki(['report', '--open']);
    expect(result.out).toBe('Wrote .doki/report.html (1 suite version(s), 2 config(s))');
    const path = join(repo.path, '.doki', 'report.html');
    expect(result.opened).toEqual([path]);
    const html = readFileSync(path, 'utf8');
    expect(html).toContain('<h2>math@v1</h2>');
    expect(html).toMatch(/<th>a<\/th><th>b<\/th>/);
    // Runs are linked relative to the report, which lives in .doki/ by default.
    expect(html).toMatch(/href="runs\/[^/"]+\/diff\.patch"/);

    const json = JSON.parse((await doki(['report', '--suite', 'math@v1', '--json'])).out);
    expect(json.suites[0].scorecards.map((c: { configId: string }) => c.configId)).toEqual(['a', 'b']);
    expect(json.suites[0].scorecards[0].overall).toMatchObject({ passRate: 1, scoredRuns: 1 });

    expect((await doki(['report', '--out', 'out/r.html'])).out).toBe('Wrote out/r.html (1 suite version(s), 2 config(s))');
    expect(readFileSync(join(repo.path, 'out', 'r.html'), 'utf8')).toMatch(/href="\.\.\/\.doki\/runs\/[^/"]+\/diff\.patch"/);
  });
});
