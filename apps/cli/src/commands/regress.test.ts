import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@doki/schema';
import { createTempRepo, fakeAdapter, type TempRepo, passThroughSandbox } from '@doki/testkit';
import { run } from '../program.ts';

const addV1 = 'module.exports = (a, b) => a - b;\n';
const addV2 = 'module.exports = (a, b) => a + b;\n';
const addTest = "if (require('../src/add.cjs')(1, 2) !== 3) process.exit(1);\n";
const writes = (content: string): AgentAdapter =>
  fakeAdapter({
    buildInvocation: ({ cwd }) => ({
      command: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync('src/add.cjs', ${JSON.stringify(content)})`],
      cwd,
    }),
  });

describe('doki baseline and regress', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function doki(args: string[], adapter: AgentAdapter = writes(addV2)) {
    const out: string[] = [];
    let error: unknown;
    try {
      await run(['node', 'doki', ...args], { io: { out: (l) => out.push(l), err: () => {}, cwd: repo!.path }, adapters: [adapter], sandboxes: [passThroughSandbox()] });
    } catch (e) {
      error = e;
    }
    return { out: out.join('\n'), error };
  }

  async function setup() {
    repo = await createTempRepo([
      { message: 'chore: initial import', files: { 'src/add.cjs': addV1 } },
      { message: 'fix: add numbers correctly', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } },
    ]);
    await doki(['mine', '--min-lines', '1', '--verify', '--test-command', 'node {files}', '--repeat', '1']);
    await doki(['suite', 'draft']);
    await doki(['suite', 'save', 'math']);
    writeFileSync(
      join(repo.path, 'doki.config.json'),
      JSON.stringify({ repeat: 2, agents: [{ id: 'good', adapter: 'fake' }, { id: 'bad', adapter: 'fake', model: 'x' }] }),
    );
  }

  it('sets a baseline and judges other configs against it', async () => {
    await setup();
    expect(String((await doki(['regress', '--suite', 'math', '--config', 'good'])).error)).toMatch(/has no baseline/);
    expect(String((await doki(['baseline', 'set', '--suite', 'math', '--config', 'good'])).error)).toMatch(/no runs of math@v1/);

    await doki(['run', '--suite', 'math', '--config', 'good']);
    const set = await doki(['baseline', 'set', '--suite', 'math', '--config', 'good']);
    expect(set.out).toContain('Baseline of math set to good (2 runs)');
    expect(set.out).toMatch(/Pass rate {5}100% {2}\(2\/2 scored runs\)/);

    // The baseline's own config needs new runs to compare.
    expect(String((await doki(['regress', '--suite', 'math', '--config', 'good'])).error)).toMatch(/no runs of math@v1 with config "good"/);
    await doki(['run', '--suite', 'math', '--config', 'good', '--repeat', '1']);
    const same = await doki(['regress', '--suite', 'math', '--config', 'good']);
    expect(same.error).toBeUndefined();
    expect(same.out).toContain('Pass rate     100%  (baseline 100%, no change)');
    expect(same.out).toContain('Result: PASS');

    await doki(['run', '--suite', 'math', '--config', 'bad'], writes(addV1));
    const worse = await doki(['regress', '--suite', 'math', '--config', 'bad']);
    expect(worse.error).toMatchObject({ exitCode: 1 });
    expect(worse.out).toContain('Pass rate     0%  (baseline 100%, -100 pts)');
    expect(worse.out).toMatch(/Regressed {5}add-numbers-correctly-[0-9a-f]{7}/);
    expect(worse.out).toContain('✓ 1 regressed task(s) (allowed 2)');
    expect(worse.out).toContain('Result: FAIL');

    const lenient = await doki(['regress', '--suite', 'math', '--config', 'bad', '--max-pass-rate-drop', '1', '--json']);
    expect(lenient.error).toBeUndefined();
    expect(JSON.parse(lenient.out)).toMatchObject({ passed: true, regressedTasks: [expect.stringMatching(/^add-numbers/)] });
  });

  it('uses the runs of one round or time range', async () => {
    await setup();
    await doki(['run', '--suite', 'math', '--config', 'good', '--round', 'r1']);
    await doki(['run', '--suite', 'math', '--config', 'good', '--round', 'r2', '--repeat', '1'], writes(addV1));

    const set = await doki(['baseline', 'set', '--suite', 'math', '--config', 'good', '--round', 'r1']);
    expect(set.out).toContain('Baseline of math set to good (2 runs)\nCounted: round "r1"');

    const second = await doki(['regress', '--suite', 'math', '--config', 'good', '--round', 'r2']);
    expect(second.error).toMatchObject({ exitCode: 1 });
    expect(second.out).toContain('Counted: round "r2", 1 run(s)\n');
    expect(second.out).toContain('Pass rate     0%  (baseline 100%, -100 pts)');

    const since = await doki(['regress', '--suite', 'math', '--config', 'good', '--since', '2020-01-01']);
    expect(since.out).toMatch(/Counted: runs started from 2020-01-01 00:00 \(UTC.*\), 1 run\(s\); left out 2 that belong to the baseline/);
    const json = await doki(['regress', '--suite', 'math', '--config', 'good', '--round', 'r2', '--json']);
    expect(JSON.parse(json.out)).toMatchObject({ selection: { round: 'r2' }, excludedRuns: 0 });

    expect(String((await doki(['regress', '--suite', 'math', '--config', 'good', '--round', 'r1'])).error)).toMatch(/belong to the baseline/);
    expect(String((await doki(['baseline', 'set', '--suite', 'math', '--config', 'good', '--round', 'r9'])).error)).toMatch(/rounds with runs: r1, r2/);
  });
});
