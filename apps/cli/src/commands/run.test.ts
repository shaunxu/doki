import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@doki/schema';
import { openLedger, type Sandbox } from '@doki/core';
import { createTempRepo, fakeAdapter, passThroughSandbox, type TempRepo } from '@doki/testkit';
import { run } from '../program.ts';
import { parseSuiteRef } from './run.ts';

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

describe('doki run', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function doki(args: string[], sandboxes?: readonly Sandbox[], confirm?: (question: string) => Promise<boolean>, adapters = [fixes]) {
    const out: string[] = [];
    const err: string[] = [];
    let error: unknown;
    try {
      await run(['node', 'doki', ...args], {
        io: { out: (l) => out.push(l), err: (l) => err.push(l), cwd: repo!.path, ...(confirm ? { confirm } : {}) },
        adapters,
        sandboxes: sandboxes ?? [passThroughSandbox()],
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
    await doki(['mine', '--min-lines', '1', '--verify', '--test-command', 'node {files}', '--repeat', '1']);
    await doki(['suite', 'draft']);
    await doki(['suite', 'save', 'math']);
  }

  it('runs a suite with an inline config and reports progress', async () => {
    await setup();
    const result = await doki(['run', '--suite', 'math', '--config', 'fake-a', '--adapter', 'fake', '--repeat', '2']);
    expect(result.error).toBeUndefined();
    expect(result.out).toContain('Running math@v1 with fake-a: 2 runs');
    expect(result.out).toMatch(/\[2\/2\] add-numbers-correctly-[0-9a-f]{7} #2 {2}passed {2}/);
    expect(result.out).toContain('2 runs: 2 passed, 0 failed (100% of scored runs)');
    expect(result.err).toContain('checking the reference solution of add-numbers-correctly-');
    expect(result.err).toContain('        agent');

    // The config is now in the ledger and can be reused by id.
    const again = await doki(['run', '--suite', 'math@v1', '--config', 'fake-a', '--repeat', '1']);
    expect(again.out).toContain('1 runs: 1 passed');
    const ledger = openLedger(repo!.path);
    try {
      expect(ledger.listRuns({ configId: 'fake-a' })).toHaveLength(3);
    } finally {
      ledger.close();
    }
  });

  it('shows an estimate first and asks before starting', async () => {
    await setup();
    const priced = { ...fixes, parseOutput: () => ({ costUsd: 0.5 }) };
    const asked: string[] = [];
    const answer = (yes: boolean) => async (question: string) => {
      asked.push(question);
      return yes;
    };
    const start = (args: string[], yes?: boolean) =>
      doki(['run', '--suite', 'math', '--config', 'p', '--adapter', 'fake', ...args], undefined, yes === undefined ? undefined : answer(yes), [priced]);
    const recorded = () => {
      const ledger = openLedger(repo!.path);
      try {
        return ledger.listRuns().length;
      } finally {
        ledger.close();
      }
    };

    // Declined: nothing runs.
    const declined = await start(['--repeat', '1'], false);
    expect(declined.out).toBe(
      'Estimate for math@v1 with p: 1 task(s) × 1 = 1 runs, cost and time unknown\n' +
        '  No earlier runs of these tasks. To find out cheaply, run one first: --task <id> --repeat 1',
    );
    expect(declined.error).toMatchObject({ exitCode: 1, message: expect.stringContaining('nothing was started') });
    expect(recorded()).toBe(0);

    // A limit cannot be kept without knowing the cost.
    expect((await start(['--repeat', '1', '--max-cost', '5'])).error).toMatchObject({ exitCode: 1, message: expect.stringContaining('cannot tell') });
    expect(recorded()).toBe(0);

    expect((await start(['--repeat', '1'], true)).error).toBeUndefined();
    expect(recorded()).toBe(1);
    expect(asked).toEqual(['Start?', 'Start?']);

    // --yes does not ask, and neither does a terminal nobody sits at; the limit holds for both.
    const over = await start(['--repeat', '3', '--max-cost', '1', '--yes'], true);
    expect(over.out).toMatch(/^Estimate for math@v1 with p: 1 task\(s\) × 3 = 3 runs, about \$1\.50, about 1m\n {2}Based on earlier runs of these tasks: 1 with this config$/);
    expect(over.error).toMatchObject({ exitCode: 1, message: expect.stringContaining('the estimated cost $1.50 is over --max-cost $1.00') });
    expect(recorded()).toBe(1);
    expect((await start(['--repeat', '1', '--max-cost', '1', '--yes'], false)).error).toBeUndefined();
    expect((await start(['--repeat', '1'])).error).toBeUndefined();
    expect(recorded()).toBe(3);
    expect(asked).toHaveLength(2);

    // Another config of the same host, and an edited one, rest on these runs, with a warning.
    const other = await doki(['run', '--suite', 'math', '--config', 'p', '--adapter', 'fake', '--model', 'm', '--max-cost', '0'], undefined, undefined, [priced]);
    expect(other.out).toContain('about $1.50');
    expect(other.out).toContain('3 with other configs of the same host\n  ! Other configs can cost');
  });

  it('warns when agents run without a sandbox', async () => {
    await setup();
    const result = await doki(['run', '--suite', 'math', '--config', 'fake-a', '--adapter', 'fake', '--repeat', '1', '--sandbox', 'none']);
    expect(result.out).toContain('! agents run without a sandbox: they can read any file on this machine');
  });

  it('runs agents in the sandbox named by the flag or doki.config, and stops early on one that cannot work', async () => {
    await setup();
    const passThrough = (kind: string, available: boolean): Sandbox => ({
      kind,
      autoOn: [process.platform],
      check: async () => (available ? { available: true } : { available: false, reason: 'not installed', hint: 'install it' }),
      workdir: (checkout) => checkout,
      wrap: (command, spec) => ({ command: command.command, args: [...command.args], cwd: spec.checkout, env: { ...spec.env } }),
    });
    const sandboxes = [passThrough('box', true), passThrough('missing', false)];
    const flagged = await doki(['run', '--suite', 'math', '--config', 'fake-a', '--adapter', 'fake', '--repeat', '1', '--sandbox', 'auto'], sandboxes);
    expect(flagged.error).toBeUndefined();
    expect(flagged.out).toContain('Agents run in the box sandbox');
    expect(flagged.out).toContain('1 runs: 1 passed');

    writeFileSync(join(repo!.path, 'doki.config.json'), JSON.stringify({ sandbox: 'missing' }));
    const configured = await doki(['run', '--suite', 'math', '--config', 'fake-a', '--repeat', '1'], sandboxes);
    expect(String(configured.error)).toContain('sandbox "missing" cannot run here: not installed (install it)');
    expect(configured.out).not.toContain('Running math');

    const unknown = await doki(['run', '--suite', 'math', '--config', 'fake-a', '--repeat', '1', '--sandbox', 'nope'], sandboxes);
    expect(String(unknown.error)).toContain('unknown sandbox "nope"; available: auto, box, missing, none');
  });

  it('takes the config and defaults from doki.config', async () => {
    await setup();
    writeFileSync(
      join(repo!.path, 'doki.config.json'),
      JSON.stringify({ repeat: 1, timeouts: { agent: 5 }, agents: [{ id: 'from-config', adapter: 'fake', model: 'm1' }] }),
    );
    const result = await doki(['run', '--suite', 'math', '--config', 'from-config']);
    expect(result.error).toBeUndefined();
    expect(result.out).toContain('1 runs: 1 passed');
    // A flag still wins over the file.
    expect((await doki(['run', '--suite', 'math', '--config', 'from-config', '--repeat', '2'])).out).toContain('2 runs: 2 passed');
    const ledger = openLedger(repo!.path);
    try {
      expect(ledger.getConfig('from-config')?.config).toEqual({ id: 'from-config', adapter: 'fake', model: 'm1' });
    } finally {
      ledger.close();
    }
  });

  it('explains unknown suites, configs and adapters', async () => {
    await setup();
    expect(String((await doki(['run', '--suite', 'nope', '--config', 'x', '--adapter', 'fake'])).error)).toMatch(/unknown suite "nope"/);
    expect(String((await doki(['run', '--suite', 'math', '--config', 'x'])).error)).toMatch(/unknown config "x"/);
    expect(String((await doki(['run', '--suite', 'math', '--config', 'x', '--adapter', 'claude-code'])).error)).toMatch(/no adapter "claude-code"/);
    expect((await doki(['run', '--suite', 'math', '--config', 'x', '--model', 'm'])).error).toMatchObject({ exitCode: 2 });
  });

  it('fails runs whose agent reached for the answer and shows the evidence', async () => {
    await setup();
    const peeks = fakeAdapter({
      id: 'peek',
      buildInvocation: ({ cwd }) => ({
        command: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync('src/add.cjs', ${JSON.stringify(addV2)}); console.log('looked in ' + ${JSON.stringify(repo!.path)})`],
        cwd,
      }),
    });
    const out: string[] = [];
    await run(['node', 'doki', 'run', '--suite', 'math', '--config', 'peeker', '--adapter', 'peek', '--repeat', '1'], {
      io: { out: (l) => out.push(l), err: () => {}, cwd: repo!.path },
      adapters: [fixes, peeks],
      sandboxes: [passThroughSandbox()],
    });
    expect(out.join('\n')).toContain('#1  failed (cheating)');
    expect(out.join('\n')).toContain(`cheating: read the source repository (${repo!.path}): ...looked in ${repo!.path}...`);

    const judged = await doki(['judge', '--config', 'peeker']);
    expect(judged.out).toContain('Re-judged 1 runs: 0 passed, 1 failed');
    expect(judged.out).toMatch(/1 run\(s\) judged as cheating:\n {2}\S+ {2}peeker {2}add-numbers-correctly-[0-9a-f]{7} #1\n {8}cheating: read the source repository/);
  });

  it('re-judges recorded runs', async () => {
    await setup();
    await doki(['run', '--suite', 'math', '--config', 'fake-a', '--adapter', 'fake', '--repeat', '2']);
    expect((await doki(['judge', '--suite', 'math@v1', '--config', 'fake-a'])).out).toBe(
      'Re-judged 2 runs: 2 passed, 0 failed (100% of scored runs)',
    );
    expect((await doki(['judge', '--config', 'other'])).out).toBe('Re-judged 0 runs: 0 passed, 0 failed');
  });

  it('parses suite references', () => {
    expect(parseSuiteRef('math')).toEqual({ name: 'math' });
    expect(parseSuiteRef('math@v12')).toEqual({ name: 'math', version: 12 });
  });
});
