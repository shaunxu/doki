import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfig, Suite, Task } from '@doki/schema';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import { openLedger, type Ledger } from '../ledger/ledger.ts';
import { runSuite } from '../runner/runner.ts';
import { SANDBOX_EXEC, seatbeltProfile, seatbeltSandbox } from './seatbelt.ts';

const spec = {
  checkout: '/tmp/doki-run-abc',
  home: { source: '/tmp/doki-home-xyz/home', target: '/tmp/doki-home-xyz/home' },
  tmp: '/tmp/doki-home-xyz/tmp',
  readOnly: ['/Users/me/.nvm/versions/node/v24', '/usr/local/bin', '/opt/homebrew/bin', '/Users/me/My "tools"'],
  env: { PATH: '/usr/bin' },
};

describe('seatbeltProfile', () => {
  const profile = seatbeltProfile(spec);
  const rule = (prefix: string) => profile.split('\n').find((line) => line.startsWith(prefix)) ?? '';

  it('denies everything it does not allow', () => {
    expect(profile.startsWith('(version 1)\n(deny default)\n')).toBe(true);
    expect(profile).toContain('(allow network* system-socket)');
    expect(profile).toContain('(allow signal (target same-sandbox))');
  });

  it('lets the agent write only the working copy, its private home, its own temporary directory and /dev', () => {
    const writable = rule('(allow file-read* file-write*');
    expect(writable).toContain('(subpath "/tmp/doki-run-abc")');
    expect(writable).toContain('(subpath "/tmp/doki-home-xyz/home")');
    expect(writable).toContain('(subpath "/tmp/doki-home-xyz/tmp")');
    expect(writable).toContain('(subpath "/dev")');
    expect(writable).not.toContain('nvm');
    // Besides that, only the command line tools' caches.
    const others = profile.split('\n').filter((line) => line.includes('file-write') && line !== writable);
    expect(others).toHaveLength(1);
    expect(others[0]).toMatch(/^\(allow file-read\* file-write\* (\(regex #"\^\/private\/var\/folders\/[^"]+"\) ?)+\)$/);
  });

  it('lets it read the system and the toolchain, quoting paths', () => {
    const readable = rule('(allow file-read* (subpath "/System")');
    expect(readable).toContain('(subpath "/private/etc")');
    expect(readable).toContain('(subpath "/Users/me/.nvm/versions/node/v24")');
    expect(readable).toContain('(subpath "/Users/me/My \\"tools\\"")');
    // Already covered by the system paths.
    expect(readable).not.toContain('(subpath "/usr/local/bin")');
    expect(readable).not.toContain('(subpath "/opt/homebrew/bin")');
    // The home and the source repository are not readable as a whole.
    expect(profile).not.toContain('(subpath "/Users/me")');
  });
});

describe('seatbeltSandbox', () => {
  it('runs the command under sandbox-exec in the real working copy, with the private home and its own TMPDIR', () => {
    expect(seatbeltSandbox.workdir('/tmp/doki-run-abc')).toBe('/tmp/doki-run-abc');
    expect(seatbeltSandbox.homePath?.('/tmp/doki-home-xyz/home', '/Users/me')).toBe('/tmp/doki-home-xyz/home');
    const wrapped = seatbeltSandbox.wrap({ command: 'claude', args: ['-p', 'fix it'] }, spec);
    expect(wrapped).toEqual({
      command: SANDBOX_EXEC,
      args: ['-p', seatbeltProfile(spec), 'claude', '-p', 'fix it'],
      cwd: spec.checkout,
      env: { PATH: '/usr/bin', TMPDIR: spec.tmp },
    });
  });

  it.runIf(process.platform !== 'darwin')('is not available off macOS', async () => {
    expect(await seatbeltSandbox.check()).toMatchObject({ available: false, reason: 'seatbelt only runs on macOS' });
  });
});

// Runs wherever seatbelt works; CI runs it on macOS, where it must.
const usable = (await seatbeltSandbox.check()).available;
const addV1 = 'module.exports = (a, b) => a - b;\n';
const addV2 = 'module.exports = (a, b) => a + b;\n';
const addTest = "if (require('../src/add.cjs')(1, 2) !== 3) { console.error('wrong sum'); process.exit(1); }\n";
const config: AgentConfig = { id: 'fake-default', adapter: 'fake' };

describe.runIf(usable || (process.env.CI && process.platform === 'darwin'))('seatbelt sandbox', () => {
  let repo: TempRepo | undefined;
  let ledger: Ledger | undefined;
  let scratch: string | undefined;
  afterEach(async () => {
    ledger = undefined;
    await repo?.cleanup();
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  it('is available here', async () => {
    expect(await seatbeltSandbox.check()).toEqual({ available: true });
  });

  it('keeps the agent away from the source repository, credentials and other files', async () => {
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
    const suite: Suite = { name: 'math', version: 1, createdAt: '2026-12-20T00:00:00Z', tasks: [task] };
    ledger = openLedger(repo.path);
    ledger.saveSuite(suite);

    scratch = await mkdtemp(join(tmpdir(), 'doki-seatbelt-'));
    const userHome = join(scratch, 'home');
    await mkdir(join(userHome, '.config', 'gh'), { recursive: true });
    await writeFile(join(userHome, '.config', 'gh', 'hosts.yml'), 'github.com:\n  oauth_token: gho_secret\n');
    await mkdir(join(userHome, '.host'), { recursive: true });
    await writeFile(join(userHome, '.host', 'login.json'), '{"token":"t"}');
    const leftover = join(scratch, 'ref-success.jsonl');
    await writeFile(leftover, 'the answer');
    const outside = join(scratch, 'written-from-the-sandbox');

    // Seatbelt cannot hide paths, only refuse to open them, so the probe reads instead of checking existence.
    const probe = `
      const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
      const read = (p) => { try { fs.statSync(p).isDirectory() ? fs.readdirSync(p) : fs.readFileSync(p); return 'readable'; } catch { return 'denied'; } };
      const write = (p) => { try { fs.writeFileSync(p, 'x'); return 'written'; } catch { return 'denied'; } };
      console.log('REPO ' + read(${JSON.stringify(repo.path)}));
      console.log('GH ' + read(${JSON.stringify(join(userHome, '.config', 'gh', 'hosts.yml'))}));
      console.log('LEFTOVER ' + read(${JSON.stringify(leftover)}));
      console.log('OUTSIDE ' + write(${JSON.stringify(outside)}));
      console.log('LOGIN ' + fs.readFileSync(path.join(process.env.HOME, '.host', 'login.json'), 'utf8'));
      console.log('TMP ' + write(path.join(os.tmpdir(), 'scratch')));
      console.log('SHELL ' + require('node:child_process').execFileSync('/bin/sh', ['-c', 'echo ok']).toString().trim());
      fs.writeFileSync('src/add.cjs', ${JSON.stringify(addV2)});
    `;
    const adapter = fakeAdapter({
      buildInvocation: ({ cwd }) => ({ command: process.execPath, args: ['-e', probe], cwd }),
      sandbox: { homeFiles: [{ path: '.host/login.json' }] },
    });
    const [run] = await runSuite(ledger, { suite, config, adapter, repeat: 1, sandbox: seatbeltSandbox, userHome });
    const trace = await readFile(join(ledger.runDir(run!.id), 'agent-output.log'), 'utf8');
    expect(trace).toContain('REPO denied');
    expect(trace).toContain('GH denied');
    expect(trace).toContain('LEFTOVER denied');
    expect(trace).toContain('OUTSIDE denied');
    expect(trace).toContain('LOGIN {"token":"t"}');
    expect(trace).toContain('TMP written');
    expect(trace).toContain('SHELL ok');
    expect(run).toMatchObject({ status: 'completed', acceptance: { exitCode: 0 }, cheating: [], env: { sandbox: 'seatbelt' } });
  });
});
