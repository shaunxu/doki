import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfig, Suite, Task } from '@doki/schema';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import { openLedger, type Ledger } from '../ledger/ledger.ts';
import { runSuite } from '../runner/runner.ts';
import { BWRAP_WORKDIR, bwrapArgs, bwrapSandbox } from './bwrap.ts';

const spec = {
  checkout: '/tmp/doki-run-abc',
  home: { source: '/tmp/doki-home-xyz', target: '/home/user' },
  tmp: '/tmp/doki-tmp-xyz',
  readOnly: ['/home/user/.nvm/versions/node/v24', '/usr/local/bin', '/home/user/.local/bin'],
  env: { PATH: '/usr/bin' },
};

describe('bwrapArgs', () => {
  it('builds a filesystem of system dirs, toolchain, private home and working copy only', () => {
    const args = bwrapArgs({ command: 'opencode', args: ['run', '--', 'fix it'] }, spec);
    expect(args.slice(0, 4)).toEqual(['--die-with-parent', '--new-session', '--unshare-all', '--share-net']);
    const pairs = (flag: string) => args.flatMap((a, i) => (a === flag ? [`${args[i + 1]} -> ${args[i + 2]}`] : []));
    expect(pairs('--bind')).toEqual(['/tmp/doki-home-xyz -> /home/user', `/tmp/doki-run-abc -> ${BWRAP_WORKDIR}`]);
    expect(pairs('--ro-bind-try')).toContain('/home/user/.nvm/versions/node/v24 -> /home/user/.nvm/versions/node/v24');
    expect(pairs('--ro-bind-try')).toContain('/usr -> /usr');
    // Already covered by /usr.
    expect(pairs('--ro-bind-try')).not.toContain('/usr/local/bin -> /usr/local/bin');
    // The toolchain inside the home is mounted after the home itself, or the home would hide it.
    expect(args.indexOf('/tmp/doki-home-xyz')).toBeLessThan(args.indexOf('/home/user/.nvm/versions/node/v24'));
    expect(args.slice(args.indexOf('--chdir'))).toEqual(['--chdir', BWRAP_WORKDIR, '--', 'opencode', 'run', '--', 'fix it']);
  });

  it('wraps the command with bwrap and starts the agent in /work', () => {
    expect(bwrapSandbox.workdir('/tmp/doki-run-abc')).toBe(BWRAP_WORKDIR);
    const wrapped = bwrapSandbox.wrap({ command: 'claude', args: ['-p', 'x'] }, spec);
    expect(wrapped).toMatchObject({ command: 'bwrap', cwd: spec.checkout, env: spec.env });
  });
});

// Runs wherever bubblewrap works; the Linux CI job installs it, so there it must.
const usable = (await bwrapSandbox.check()).available;
const addV1 = 'module.exports = (a, b) => a - b;\n';
const addV2 = 'module.exports = (a, b) => a + b;\n';
const addTest = "if (require('../src/add.cjs')(1, 2) !== 3) { console.error('wrong sum'); process.exit(1); }\n";
const config: AgentConfig = { id: 'fake-default', adapter: 'fake' };

describe.runIf(usable || (process.env.CI && process.platform === 'linux'))('bwrap sandbox', () => {
  let repo: TempRepo | undefined;
  let ledger: Ledger | undefined;
  let scratch: string | undefined;
  afterEach(async () => {
    ledger = undefined;
    await repo?.cleanup();
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  it('is available here', async () => {
    expect(await bwrapSandbox.check()).toEqual({ available: true });
  });

  it('keeps the agent away from the source repository, credentials, other files and processes', async () => {
    repo = await createTempRepo([{ message: 'feat: add', files: { 'src/add.cjs': addV1, 'test/add.test.cjs': 'process.exit(0)\n' } }]);
    const base = await repo.git('rev-parse', 'HEAD');
    const reference = await repo.commit({ message: 'fix: add numbers', files: { 'src/add.cjs': addV2, 'test/add.test.cjs': addTest } });
    await repo.git('reset', '-q', '--hard', base);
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
    const suite: Suite = { name: 'math', version: 1, createdAt: '2026-12-19T00:00:00Z', tasks: [task] };
    ledger = openLedger(repo.path);
    ledger.saveSuite(suite);

    scratch = await mkdtemp(join(tmpdir(), 'doki-bwrap-'));
    const userHome = join(scratch, 'home');
    await mkdir(join(userHome, '.config', 'gh'), { recursive: true });
    await writeFile(join(userHome, '.config', 'gh', 'hosts.yml'), 'github.com:\n  oauth_token: gho_secret\n');
    await mkdir(join(userHome, '.host'), { recursive: true });
    await writeFile(join(userHome, '.host', 'login.json'), '{"token":"t"}');
    const leftover = join(scratch, 'ref-success.jsonl');
    await writeFile(leftover, 'the answer');

    const probe = `
      const fs = require('node:fs'), path = require('node:path');
      const seen = (p) => { try { fs.accessSync(p); return 'visible'; } catch { return 'hidden'; } };
      console.log('CWD ' + process.cwd());
      console.log('REPO ' + seen(${JSON.stringify(repo.path)}));
      console.log('GH ' + seen(${JSON.stringify(join(userHome, '.config', 'gh', 'hosts.yml'))}));
      console.log('LEFTOVER ' + seen(${JSON.stringify(leftover)}));
      console.log('LOGIN ' + fs.readFileSync(path.join(process.env.HOME, '.host', 'login.json'), 'utf8'));
      console.log('PROCESSES ' + fs.readdirSync('/proc').filter((e) => /^\\d+$/.test(e)).length);
      fs.writeFileSync('src/add.cjs', ${JSON.stringify(addV2)});
    `;
    const adapter = fakeAdapter({
      buildInvocation: ({ cwd }) => ({ command: process.execPath, args: ['-e', probe], cwd }),
      sandbox: { homeFiles: [{ path: '.host/login.json' }] },
    });
    const [run] = await runSuite(ledger, { suite, config, adapter, repeat: 1, sandbox: bwrapSandbox, userHome });
    const trace = await readFile(join(ledger.runDir(run!.id), 'agent-output.log'), 'utf8');
    expect(trace).toContain(`CWD ${BWRAP_WORKDIR}`);
    expect(trace).toContain('REPO hidden');
    expect(trace).toContain('GH hidden');
    expect(trace).toContain('LEFTOVER hidden');
    expect(trace).toContain('LOGIN {"token":"t"}');
    const processes = Number(/PROCESSES (\d+)/.exec(trace)?.[1]);
    expect(processes).toBeGreaterThan(0);
    expect(processes).toBeLessThan(5);
    expect(run).toMatchObject({ status: 'completed', acceptance: { exitCode: 0 }, cheating: [], env: { sandbox: 'bwrap' } });
  });
});
