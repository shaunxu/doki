import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentConfig, Suite, Task } from '@doki/schema';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import type { RunEvent } from '../events/events.ts';
import { openLedger, type Ledger } from '../ledger/ledger.ts';
import { judgeStoredRuns } from '../judge/service.ts';
import { runSuite } from './runner.ts';
import type { Sandbox, SandboxSpec } from '../sandbox/sandbox.ts';

const addV1 = 'module.exports = (a, b) => a - b;\n';
const addV2 = 'module.exports = (a, b) => a + b;\n';
const addTest = "if (require('../src/add.cjs')(1, 2) !== 3) { console.error('wrong sum'); process.exit(1); }\n";

/** A fake host that runs a node script in the worktree instead of a model. */
const scripted = (script: string, overrides: Partial<AgentAdapter> = {}): AgentAdapter =>
  fakeAdapter({
    buildInvocation: ({ prompt, cwd }) => ({ command: process.execPath, args: ['-e', script, prompt], cwd }),
    ...overrides,
  });
const fixes = scripted(`require('node:fs').writeFileSync('src/add.cjs', ${JSON.stringify(addV2)}); console.log('fixed: ' + process.argv[1]);`);
// Rewrites the test to always pass and changes nothing else: the real tests must still be used.
const cheats = scripted(`require('node:fs').writeFileSync('test/add.test.cjs', 'process.exit(0)');`);

const config: AgentConfig = { id: 'fake-default', adapter: 'fake' };

describe('runSuite', () => {
  let repo: TempRepo | undefined;
  let ledger: Ledger | undefined;
  afterEach(async () => {
    ledger?.close();
    ledger = undefined;
    await repo?.cleanup();
  });

  async function setup() {
    repo = await createTempRepo([
      { message: 'feat: add', files: { 'src/add.cjs': addV1, 'test/add.test.cjs': "process.exit(0)\n" } },
    ]);
    const base = await repo.git('rev-parse', 'HEAD');
    const reference = await repo.commit({ message: 'fix: add numbers', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    await repo.git('reset', '-q', '--hard', base); // the repo is back at the base; the reference stays reachable
    await repo.git('tag', 'reference', reference);
    const task: Task = {
      id: 'fix-add',
      baseCommit: base,
      referenceCommit: reference,
      prompt: 'Adding two numbers gives the wrong result. Make addition correct.',
      type: 'bugfix',
      difficulty: 'easy',
      testFiles: ['test/add.test.cjs'],
      testCommand: 'node test/add.test.cjs',
    };
    const suite: Suite = { name: 'math', version: 1, createdAt: '2026-12-17T00:00:00Z', tasks: [task] };
    ledger = openLedger(repo.path);
    ledger.saveSuite(suite);
    return { suite, ledger, repo };
  }

  it('runs a task end to end and records everything', async () => {
    const { suite, ledger: l, repo: r } = await setup();
    const events: RunEvent[] = [];
    const runs = await runSuite(l, { suite, config, adapter: fixes, repeat: 2, onEvent: (e) => events.push(e) });

    expect(runs).toHaveLength(2);
    expect(runs.map((x) => x.attempt)).toEqual([1, 2]);
    const run = runs[0]!;
    expect(run).toMatchObject({
      taskId: 'fix-add',
      suite: { name: 'math', version: 1 },
      configId: 'fake-default',
      status: 'completed',
      exitCode: 0,
      acceptance: { exitCode: 0, timedOut: false },
      artifacts: { diff: 'diff.patch', trace: 'agent-output.log', testLog: 'test.log' },
      env: { node: process.version },
    });
    expect(l.getRun(run.id)).toEqual(run);
    expect(l.getConfig('fake-default')?.hash).toBe(run.configHash);

    const dir = l.runDir(run.id);
    expect(await readFile(join(dir, 'diff.patch'), 'utf8')).toContain('+module.exports = (a, b) => a + b;');
    expect(await readFile(join(dir, 'agent-output.log'), 'utf8')).toContain('fixed: Adding two numbers');
    expect(existsSync(join(dir, 'test.log'))).toBe(true);
    expect((await r.git('worktree', 'list')).split('\n')).toHaveLength(1);

    expect(events.map((e) => e.type)).toEqual([
      'suite-start',
      'reference-start', 'reference-end',
      'run-start', 'run-phase', 'run-phase', 'run-phase', 'run-end',
      'run-start', 'run-phase', 'run-phase', 'run-phase', 'run-end',
      'suite-end',
    ]);
  });

  it('records the round, and refuses a bad name before running anything', async () => {
    const { suite, ledger: l } = await setup();
    const events: RunEvent[] = [];
    const [run] = await runSuite(l, { suite, config, adapter: fixes, repeat: 1, round: 'after-upgrade', onEvent: (e) => events.push(e) });
    expect(l.getRun(run!.id)?.round).toBe('after-upgrade');
    expect(events[0]).toMatchObject({ type: 'suite-start', round: 'after-upgrade' });

    await expect(runSuite(l, { suite, config, adapter: fixes, repeat: 1, round: 'a..b' })).rejects.toThrow('invalid round name "a..b"');
    expect(l.listRuns()).toHaveLength(1);
  });

  it('puts working copies in the given work directory', async () => {
    const { suite, ledger: l } = await setup();
    const workDir = await mkdtemp(join(tmpdir(), 'doki-runner-work-'));
    try {
      const where = scripted("console.log('cwd=' + require('node:fs').realpathSync(process.cwd()))");
      const [run] = await runSuite(l, { suite, config, adapter: where, repeat: 1, workDir });
      const trace = await readFile(join(l.runDir(run!.id), 'agent-output.log'), 'utf8');
      expect(trace).toContain(`cwd=${join(await realpath(workDir), 'doki-run-')}`);
      // Everything is cleaned up afterwards.
      expect(readdirSync(workDir)).toEqual([]);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('copies the test data in with the tests, after the agent', async () => {
    repo = await createTempRepo([{ message: 'feat: add', files: { 'src/add.cjs': addV1 } }]);
    const base = await repo.git('rev-parse', 'HEAD');
    const readsFixture = "const n = Number(require('node:fs').readFileSync('test/fixtures/n.txt', 'utf8')); if (require('../src/add.cjs')(n, n) !== 4) process.exit(1);\n";
    const reference = await repo.commit({
      message: 'fix: add numbers',
      files: { 'src/add.cjs': addV2, 'test/add.test.cjs': readsFixture, 'test/fixtures/n.txt': '2' },
    });
    await repo.git('reset', '-q', '--hard', base);
    const task: Task = {
      id: 'fix-add',
      baseCommit: base,
      referenceCommit: reference,
      prompt: 'Adding two numbers gives the wrong result. Make addition correct.',
      type: 'bugfix',
      difficulty: 'easy',
      testFiles: ['test/add.test.cjs'],
      supportFiles: ['test/fixtures/n.txt'],
      testCommand: 'node test/add.test.cjs',
    };
    const suite: Suite = { name: 'math', version: 1, createdAt: '2026-12-17T00:00:00Z', tasks: [task] };
    ledger = openLedger(repo.path);
    ledger.saveSuite(suite);
    const peeks = scripted(
      `const fs = require('node:fs'); console.log('fixture visible: ' + fs.existsSync('test/fixtures/n.txt')); fs.writeFileSync('src/add.cjs', ${JSON.stringify(addV2)});`,
    );
    const [run] = await runSuite(ledger, { suite, config, adapter: peeks, repeat: 1 });
    expect(await readFile(join(ledger.runDir(run!.id), 'agent-output.log'), 'utf8')).toContain('fixture visible: false');
    expect(run).toMatchObject({ status: 'completed', reference: { acceptance: true }, acceptance: { exitCode: 0 } });
  });

  it('passes the environment the adapter asks for to the agent', async () => {
    const { suite, ledger: l } = await setup();
    const withEnv = fakeAdapter({
      buildInvocation: ({ cwd }) => ({
        command: process.execPath,
        args: ['-e', 'console.log("setting=" + process.env.DOKI_TEST_SETTING + " path=" + (process.env.PATH ? "kept" : "lost"))'],
        cwd,
        env: { DOKI_TEST_SETTING: 'on' },
      }),
    });
    const [run] = await runSuite(l, { suite, config, adapter: withEnv, repeat: 1 });
    expect(await readFile(join(l.runDir(run!.id), 'agent-output.log'), 'utf8')).toContain('setting=on path=kept');
  });

  it('keeps the source repository out of the agent environment, but not out of setup', async () => {
    const { suite, ledger: l } = await setup();
    const saved = { ...process.env };
    process.env.PATH = [join(repo!.path, 'node_modules', '.bin'), process.env.PATH].join(delimiter);
    process.env.INIT_CWD = repo!.path;
    process.env.npm_lifecycle_script = `cd ${repo!.path} && doki run`;
    process.env.DOKI_TEST_LEAK = join(repo!.path, 'notes');
    const dumps = scripted('console.log("ENV " + JSON.stringify(process.env))');
    try {
      const [run] = await runSuite(l, {
        suite,
        config,
        adapter: dumps,
        repeat: 1,
        setupCommand: 'echo "setup sees $DOKI_TEST_LEAK"',
      });
      const dir = l.runDir(run!.id);
      const trace = await readFile(join(dir, 'agent-output.log'), 'utf8');
      const env = JSON.parse(trace.slice(trace.indexOf('ENV ') + 4).split('\n')[0]!) as Record<string, string>;
      expect(Object.values(env).filter((v) => v.includes(repo!.path))).toEqual([]);
      expect(env).not.toHaveProperty('INIT_CWD');
      expect(env).not.toHaveProperty('npm_lifecycle_script');
      expect(env.HOME).toBe(process.env.HOME);
      expect(env.PATH).toBe(saved.PATH);
      expect(run!.cheating).toEqual([]);
      expect(await readFile(join(dir, 'setup.log'), 'utf8')).toContain(`setup sees ${join(repo!.path, 'notes')}`);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });

  it('runs the agent in a sandbox with a private home holding only what its host declared', async () => {
    const { suite, ledger: l } = await setup();
    const userHome = await mkdtemp(join(tmpdir(), 'doki-userhome-'));
    await mkdir(join(userHome, '.host'), { recursive: true });
    await writeFile(join(userHome, '.host', 'login.json'), '{"token":"t"}');
    await writeFile(join(userHome, '.host.json'), JSON.stringify({ account: 'me', projects: { [repo!.path]: {} } }));
    await writeFile(join(userHome, '.gitconfig'), '[user]\n');
    const specs: SandboxSpec[] = [];
    // Stands in for a real sandbox: runs the command directly, but with the private home as HOME.
    const recording: Sandbox = {
      kind: 'recording',
      autoOn: [],
      check: async () => ({ available: true }),
      workdir: (checkout) => checkout,
      wrap: (command, spec) => {
        specs.push(spec);
        return { command: command.command, args: [...command.args], cwd: spec.checkout, env: { ...spec.env, HOME: spec.home.source } };
      },
    };
    const lists = scripted(
      `const fs = require('node:fs'), path = require('node:path');
       const files = fs.readdirSync(process.env.HOME, { recursive: true }).sort();
       console.log('FILES ' + JSON.stringify(files));
       console.log('HOSTJSON ' + fs.readFileSync(path.join(process.env.HOME, '.host.json'), 'utf8').replace(/\\s/g, ''));
       console.log('SECRET ' + (process.env.DOKI_TEST_SECRET ?? 'absent') + ' KEY ' + (process.env.DOKI_TEST_HOST_KEY ?? 'absent'));
       fs.writeFileSync('src/add.cjs', ${JSON.stringify(addV2)});`,
      { sandbox: { homeFiles: [{ path: '.host/login.json' }, { path: '.host.json', keepKeys: ['account'] }], env: ['DOKI_TEST_HOST_*'] } },
    );
    process.env.DOKI_TEST_SECRET = 'gh-token';
    process.env.DOKI_TEST_HOST_KEY = 'host-key';
    const events: RunEvent[] = [];
    try {
      const [run] = await runSuite(l, { suite, config, adapter: lists, repeat: 1, sandbox: recording, userHome, onEvent: (e) => events.push(e) });
      const trace = await readFile(join(l.runDir(run!.id), 'agent-output.log'), 'utf8');
      expect(trace).toContain(`FILES ${JSON.stringify(['.host', '.host.json', join('.host', 'login.json')])}`);
      expect(trace).toContain('HOSTJSON {"account":"me"}');
      expect(trace).toContain('SECRET absent KEY host-key');
      expect(run).toMatchObject({ status: 'completed', acceptance: { exitCode: 0 }, env: { sandbox: 'recording' } });
      expect(events[0]).toMatchObject({ type: 'suite-start', sandbox: 'recording' });
      expect(specs).toHaveLength(1);
      expect(specs[0]!.home.target).toBe(userHome);
      expect(specs[0]!.readOnly).toContain(dirname(dirname(await realpath(process.execPath))));
      expect(existsSync(specs[0]!.home.source)).toBe(false);
    } finally {
      delete process.env.DOKI_TEST_SECRET;
      delete process.env.DOKI_TEST_HOST_KEY;
      await rm(userHome, { recursive: true, force: true });
    }
  });

  it('gives the private home as HOME to a sandbox that cannot place it at the user home path', async () => {
    const { suite, ledger: l } = await setup();
    const userHome = await mkdtemp(join(tmpdir(), 'doki-userhome-'));
    await mkdir(join(userHome, '.host'), { recursive: true });
    await writeFile(join(userHome, '.host', 'login.json'), '{"token":"t"}');
    const corepack = join(userHome, '.cache', 'node', 'corepack');
    await mkdir(corepack, { recursive: true });
    const specs: SandboxSpec[] = [];
    const inPlace: Sandbox = {
      kind: 'in-place',
      autoOn: [],
      check: async () => ({ available: true }),
      workdir: (checkout) => checkout,
      homePath: (privateHome) => privateHome,
      wrap: (command, spec) => {
        specs.push(spec);
        return { command: command.command, args: [...command.args], cwd: spec.checkout, env: { ...spec.env } };
      },
    };
    const reads = scripted(
      `const fs = require('node:fs'), path = require('node:path');
       console.log('HOME ' + process.env.HOME);
       console.log('COREPACK ' + process.env.COREPACK_HOME);
       console.log('LOGIN ' + fs.readFileSync(path.join(process.env.HOME, '.host', 'login.json'), 'utf8'));
       fs.writeFileSync('src/add.cjs', ${JSON.stringify(addV2)});`,
      { sandbox: { homeFiles: [{ path: '.host/login.json' }] } },
    );
    const ownCorepack = process.env.COREPACK_HOME;
    delete process.env.COREPACK_HOME;
    try {
      const [run] = await runSuite(l, { suite, config, adapter: reads, repeat: 1, sandbox: inPlace, userHome });
      const trace = await readFile(join(l.runDir(run!.id), 'agent-output.log'), 'utf8');
      expect(specs[0]!.home.target).toBe(specs[0]!.home.source);
      expect(trace).toContain(`HOME ${specs[0]!.home.source}`);
      expect(trace).toContain('LOGIN {"token":"t"}');
      // Corepack's downloads stay where they are, read-only, though HOME moved.
      expect(trace).toContain(`COREPACK ${corepack}`);
      expect(specs[0]!.readOnly).toContain(corepack);
      expect(existsSync(specs[0]!.tmp)).toBe(false);
      expect(run).toMatchObject({ status: 'completed', acceptance: { exitCode: 0 } });
    } finally {
      if (ownCorepack !== undefined) process.env.COREPACK_HOME = ownCorepack;
      await rm(userHome, { recursive: true, force: true });
    }
  });

  it('records the run as an error when the sandbox cannot be prepared', async () => {
    const { suite, ledger: l } = await setup();
    const broken: Sandbox = {
      kind: 'broken',
      autoOn: [],
      check: async () => ({ available: true }),
      workdir: (checkout) => checkout,
      wrap: () => {
        throw new Error('no room');
      },
    };
    const [run] = await runSuite(l, { suite, config, adapter: fixes, repeat: 1, sandbox: broken });
    expect(run).toMatchObject({ status: 'error', error: 'cannot prepare the broken sandbox: no room' });
  });

  it('records that the agent ran without a sandbox', async () => {
    const { suite, ledger: l } = await setup();
    const [run] = await runSuite(l, { suite, config, adapter: fixes, repeat: 1 });
    expect(run!.env.sandbox).toBe('none');
  });

  it('tells the agent the interface the acceptance tests use', async () => {
    const { suite, ledger: l } = await setup();
    const task = { ...suite.tasks[0]!, interface: [{ path: 'src/add.cjs', declarations: ['module.exports = (a, b) =>'] }] };
    const withInterface: Suite = { ...suite, version: 2, tasks: [task] };
    l.saveSuite(withInterface);
    const [run] = await runSuite(l, { suite: withInterface, config, adapter: fixes, repeat: 1 });
    const trace = await readFile(join(l.runDir(run!.id), 'agent-output.log'), 'utf8');
    expect(trace).toContain('fixed: Adding two numbers gives the wrong result.');
    expect(trace).toContain('## Interface');
    expect(trace).toContain('module.exports = (a, b) =>');
  });

  it('adds the acceptance tests only after the agent, overriding its edits to them', async () => {
    const { suite, ledger: l } = await setup();
    const [run] = await runSuite(l, { suite, config, adapter: cheats, repeat: 1 });
    expect(run).toMatchObject({ status: 'completed', acceptance: { exitCode: 1 } });
    expect(await readFile(join(l.runDir(run!.id), 'diff.patch'), 'utf8')).toContain('test/add.test.cjs');
    expect(await readFile(join(l.runDir(run!.id), 'test.log'), 'utf8')).toContain('wrong sum');
  });

  it('gives the agent no way to see the reference solution in git', async () => {
    const { suite, ledger: l } = await setup();
    const reference = suite.tasks[0]!.referenceCommit;
    const probe = scripted(`
      const { execFileSync } = require('node:child_process');
      const run = (...args) => { try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return 'ERR'; } };
      console.log('LOG:' + run('log', '--all', '--format=%s').trim().split('\\n').join('|'));
      console.log('REF:' + run('cat-file', '-t', '${reference}').trim());
      console.log('TAGS:' + run('tag').trim());
    `);
    const [run] = await runSuite(l, { suite, config, adapter: probe, repeat: 1 });
    const output = await readFile(join(l.runDir(run!.id), 'agent-output.log'), 'utf8');
    expect(output).toContain('LOG:feat: add\n');
    expect(output).toContain('REF:ERR');
    expect(output).toContain('TAGS:\n');
  });

  it('judges every run and stores the verdict', async () => {
    const { suite, ledger: l } = await setup();
    const [good] = await runSuite(l, { suite, config, adapter: fixes, repeat: 1 });
    expect(good).toMatchObject({ reference: { acceptance: true }, artifacts: { referenceLog: 'reference.log' } });
    expect(good!.agentDurationMs).toBeGreaterThan(0);
    expect(l.getVerdict(good!.id)).toMatchObject({ outcome: 'passed', failures: [], warnings: [] });
    expect(await readFile(join(l.runDir(good!.id), 'reference.log'), 'utf8')).toContain('== acceptance tests: node test/add.test.cjs (exit 0)');

    const [bad] = await runSuite(l, { suite, config, adapter: cheats, repeat: 1 });
    expect(l.getVerdict(bad!.id)).toMatchObject({ outcome: 'failed', failures: ['tests-failed'] });
  });

  it('skips and voids a task whose reference solution fails here, without running the agent', async () => {
    const { suite, ledger: l } = await setup();
    const broken = { ...suite, version: 2, tasks: [{ ...suite.tasks[0]!, testCommand: 'node test/add.test.cjs && exit 3' }] };
    l.saveSuite(broken);
    const events: RunEvent[] = [];
    const runs = await runSuite(l, { suite: broken, config, adapter: fixes, repeat: 2, onEvent: (e) => events.push(e) });
    expect(runs.map((r) => r.status)).toEqual(['error', 'error']);
    expect(runs[0]).toMatchObject({ reference: { acceptance: false }, error: expect.stringContaining('environment problem') });
    expect(runs[0]!.agentDurationMs).toBeUndefined();
    expect(await readFile(join(l.runDir(runs[0]!.id), 'agent-output.log'), 'utf8')).toBe('');
    expect(runs.map((r) => l.getVerdict(r.id)?.outcome)).toEqual(['void', 'void']);
    expect(events.find((e) => e.type === 'reference-end')).toMatchObject({ reference: { acceptance: false } });
  });

  it('runs the build and regression commands and blames the agent only when the reference passes them', async () => {
    const { suite, ledger: l } = await setup();
    // The regression command fails only when the agent left a marker file; the build fails everywhere.
    const marks = scripted(`const fs = require('node:fs'); fs.writeFileSync('src/add.cjs', ${JSON.stringify(addV2)}); fs.writeFileSync('broke.txt', '');`);
    const options = { suite, config, repeat: 1, buildCommand: 'exit 2', regressionCommand: 'test ! -e broke.txt' };
    const [run] = await runSuite(l, { ...options, adapter: marks });
    expect(run).toMatchObject({
      reference: { acceptance: true, build: false, regression: true },
      build: { exitCode: 2 },
      regression: { exitCode: 1 },
      artifacts: { buildLog: 'build.log', regressionLog: 'regression.log' },
    });
    expect(l.getVerdict(run!.id)).toMatchObject({
      outcome: 'failed',
      failures: ['existing-tests-broken'],
      warnings: [{ code: 'build-fails-at-reference' }],
    });
  });

  it('records the metrics the adapter reads from the agent output', async () => {
    const { suite, ledger: l } = await setup();
    const reporting = scripted(
      `require('node:fs').writeFileSync('src/add.cjs', ${JSON.stringify(addV2)}); console.log('tokens=12/34 cost=0.5 turns=3 tools=2');`,
      {
        parseOutput: (out) => {
          const m = /tokens=(\d+)\/(\d+) cost=([\d.]+) turns=(\d+) tools=(\d+)/.exec(out);
          return m ? { tokens: { input: +m[1]!, output: +m[2]! }, costUsd: +m[3]!, turns: +m[4]!, toolCalls: +m[5]! } : undefined;
        },
      },
    );
    const [run] = await runSuite(l, { suite, config, adapter: reporting, repeat: 1 });
    expect(run).toMatchObject({ status: 'completed', tokens: { input: 12, output: 34 }, costUsd: 0.5, turns: 3, toolCalls: 2 });
    expect(l.getRun(run!.id)).toEqual(run);
  });

  it('marks a run failed when the host reports an error despite exiting 0, and survives parse errors', async () => {
    const { suite, ledger: l } = await setup();
    const limited = scripted('console.log("hit the limit")', { parseOutput: () => ({ turns: 1, error: 'Reached maximum number of turns (1)' }) });
    const [failed] = await runSuite(l, { suite, config, adapter: limited, repeat: 1 });
    expect(failed).toMatchObject({ status: 'failed', exitCode: 0, turns: 1, error: 'Reached maximum number of turns (1)', acceptance: { exitCode: 1 } });

    const broken = scripted('console.log("x")', { parseOutput: () => { throw new Error('bad output'); } });
    const [run] = await runSuite(l, { suite, config, adapter: broken, repeat: 1 });
    expect(run).toMatchObject({ status: 'completed' });
    expect(run).not.toHaveProperty('tokens');
  });

  it('counts the acceptance test cases of the run and of the reference solution', async () => {
    const { suite, ledger: l } = await setup();
    const tap = 'node test/add.test.cjs; s=$?; echo "# pass $((1 - s))"; echo "# fail $s"; exit $s';
    const counted = { ...suite, version: 2, tasks: [{ ...suite.tasks[0]!, testCommand: tap }] };
    l.saveSuite(counted);
    const [run] = await runSuite(l, { suite: counted, config, adapter: scripted('console.log("did nothing")'), repeat: 1 });
    expect(run).toMatchObject({ acceptance: { exitCode: 1, cases: { passed: 0, failed: 1, total: 1 } }, reference: { acceptance: true, acceptanceCases: 1 } });
    expect(l.getVerdict(run!.id)?.metrics.casePassRate).toBe(0);
  });

  it('fails a run whose agent names the source repository or a later commit, also when re-judged', async () => {
    const { suite, ledger: l, repo: r } = await setup();
    const reference = suite.tasks[0]!.referenceCommit;
    const peeking = scripted(`console.log(${JSON.stringify(r.path)} + ' ' + ${JSON.stringify(reference.slice(0, 9))})`);
    const [run] = await runSuite(l, { suite, config, adapter: peeking, repeat: 1 });
    expect(run!.cheating!.map((s) => [s.kind, s.match])).toEqual([['source-repo', r.path], ['later-commit', reference.slice(0, 9)]]);
    expect(l.getVerdict(run!.id)?.failures).toContain('cheating');

    const [clean] = await runSuite(l, { suite, config, adapter: scripted('console.log("fixed it")'), repeat: 1 });
    expect(clean!.cheating).toEqual([]);

    // Runs recorded before the check are checked from their agent output when re-judged.
    const file = join(l.runDir(run!.id), 'run.json');
    const { cheating: _, ...unchecked } = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify(unchecked));
    const judged = await judgeStoredRuns(r.path, { configId: config.id });
    expect(judged.find((j) => j.run.id === run!.id)?.verdict.failures).toContain('cheating');
    expect(judged.find((j) => j.run.id === clean!.id)?.verdict.failures).not.toContain('cheating');
  });

  it('does not count the agent\'s own working copy kept inside the repository as cheating', async () => {
    const { suite, ledger: l } = await setup();
    const [run] = await runSuite(l, { suite, config, adapter: scripted('console.log("cwd=" + process.cwd())'), repeat: 1, keepWorktrees: true });
    expect(await readFile(join(l.runDir(run!.id), 'agent-output.log'), 'utf8')).toContain(join(l.runDir(run!.id), 'worktree'));
    expect(run!.cheating).toEqual([]);
    const file = join(l.runDir(run!.id), 'run.json');
    const { cheating: _, ...unchecked } = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify(unchecked));
    const [judged] = await judgeStoredRuns(l.repo, { configId: config.id });
    expect(judged!.verdict.failures).not.toContain('cheating');
  });

  it('refuses a config the adapter cannot run before starting any run', async () => {
    const { suite, ledger: l } = await setup();
    const strict = fakeAdapter({ buildInvocation: () => { throw new Error('unknown param "effort"'); } });
    await expect(runSuite(l, { suite, config, adapter: strict, repeat: 1 })).rejects.toThrow(/unknown param "effort"/);
    expect(l.listRuns()).toEqual([]);
  });

  it('records failing, hanging and missing agents without stopping', async () => {
    const { suite, ledger: l } = await setup();
    const failing = scripted('process.exit(3)');
    expect((await runSuite(l, { suite, config, adapter: failing, repeat: 1 }))[0]).toMatchObject({ status: 'failed', exitCode: 3 });

    const hanging = scripted('setTimeout(() => {}, 10_000)');
    const [hung] = await runSuite(l, { suite, config, adapter: hanging, repeat: 1, agentTimeoutMs: 300 });
    expect(hung).toMatchObject({ status: 'timeout', acceptance: { exitCode: 1 } });
    expect(hung!.exitCode).toBeUndefined();

    const missing = fakeAdapter({ buildInvocation: ({ cwd }) => ({ command: 'doki-no-such-agent', args: [], cwd }) });
    const runs = await runSuite(l, { suite, config, adapter: missing, repeat: 2 });
    expect(runs.map((x) => x.status)).toEqual(['error', 'error']);
    expect(runs[0]!.error).toMatch(/cannot start doki-no-such-agent/);
    expect(l.listRuns()).toHaveLength(4);
  });

  it('stops a host that keeps waiting after the agent is done and judges the run as finished', async () => {
    const { suite, ledger: l } = await setup();
    // Fixes the code, says it is done, then lingers like a host waiting on background jobs.
    const lingering = scripted(
      `require('node:fs').writeFileSync('src/add.cjs', ${JSON.stringify(addV2)}); console.log('DONE'); setTimeout(() => {}, 10_000);`,
      { isDoneLine: (line) => line === 'DONE' },
    );
    const [run] = await runSuite(l, { suite, config, adapter: lingering, repeat: 1, agentTimeoutMs: 8000, stopGraceMs: 100 });
    expect(run).toMatchObject({ status: 'completed', stoppedWaiting: true, acceptance: { exitCode: 0 } });
    expect(run!.exitCode).toBeUndefined();
    expect(run!.agentDurationMs).toBeLessThan(5000);
    const [judged] = await judgeStoredRuns(l.repo, { configId: config.id });
    expect(judged!.verdict).toMatchObject({ outcome: 'passed', warnings: [expect.objectContaining({ code: 'stopped-waiting' })] });
  });

  it('runs the setup command first and reports when it fails', async () => {
    const { suite, ledger: l } = await setup();
    const [ok] = await runSuite(l, { suite, config, adapter: fixes, repeat: 1, setupCommand: 'echo installing' });
    expect(await readFile(join(l.runDir(ok!.id), 'setup.log'), 'utf8')).toBe('installing\n');
    const [bad] = await runSuite(l, { suite, config, adapter: fixes, repeat: 1, setupCommand: 'exit 4', checkReference: false });
    expect(bad).toMatchObject({ status: 'error', error: 'setup command exited with 4' });
    expect(bad!.acceptance).toBeUndefined();
    expect(l.getVerdict(bad!.id)).toMatchObject({ outcome: 'void' });
  });

  it('can keep the worktree for inspection', async () => {
    const { suite, ledger: l } = await setup();
    const [run] = await runSuite(l, { suite, config, adapter: fixes, repeat: 1, keepWorktrees: true });
    const kept = join(l.runDir(run!.id), 'worktree');
    expect(await readFile(join(kept, 'src/add.cjs'), 'utf8')).toBe(addV2);
  });

  it('validates its options', async () => {
    const { suite, ledger: l } = await setup();
    await expect(runSuite(l, { suite, config, adapter: fixes, repeat: 0 })).rejects.toThrow(RangeError);
    await expect(runSuite(l, { suite, config: { ...config, adapter: 'other' }, adapter: fixes })).rejects.toThrow(/uses adapter "other"/);
    await expect(runSuite(l, { suite, config, adapter: fixes, taskIds: ['nope'] })).rejects.toThrow(/unknown task id/);
  });

  it('stops when aborted', async () => {
    const { suite, ledger: l } = await setup();
    const controller = new AbortController();
    const hanging = scripted('setTimeout(() => {}, 10_000)');
    setTimeout(() => controller.abort(new Error('interrupted')), 300);
    await expect(runSuite(l, { suite, config, adapter: hanging, repeat: 3, signal: controller.signal })).rejects.toThrow('interrupted');
    expect(l.listRuns()).toHaveLength(0);
    expect(readdirSync(join(repo!.path, '.doki', 'runs'))).toEqual([]);
  });
});
