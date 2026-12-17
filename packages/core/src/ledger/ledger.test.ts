import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfig, Run, Suite, Task, Verdict } from '@doki/schema';
import { createTempDir, type TempDir } from '@doki/testkit';
import { openLedger, type Ledger } from './ledger.ts';
import { LATEST_VERSION, currentVersion, migrate } from './migrations.ts';
import { newRunId, runDir } from './paths.ts';

const task: Task = {
  id: 'fix-login',
  baseCommit: 'a1b2c3d',
  referenceCommit: 'b2c3d4e',
  prompt: 'Fix the login crash.',
  type: 'bugfix',
  difficulty: 'easy',
  testFiles: ['login.test.ts'],
  testCommand: 'npm test',
};
const task2: Task = { ...task, id: 'add-logout', type: 'feature' };
const suite: Suite = { name: 'bugfix', version: 1, createdAt: '2026-12-17T09:00:00Z', tasks: [task, task2] };
const config: AgentConfig = { id: 'cc', adapter: 'claude-code', model: 'claude-sonnet-5-5' };

function makeRun(id: string, configHash: string, overrides: Partial<Run> = {}): Run {
  return {
    id,
    taskId: task.id,
    suite: { name: 'bugfix', version: 1 },
    configId: 'cc',
    configHash,
    attempt: 1,
    status: 'completed',
    startedAt: '2026-12-17T10:00:00Z',
    durationMs: 1000,
    artifacts: { diff: 'diff.patch' },
    env: { doki: '0.0.0', hostVersion: '2.3.0', node: 'v24.0.0', platform: 'linux-x64' },
    ...overrides,
  };
}

describe('ledger', () => {
  let dir: TempDir;
  let ledger: Ledger | undefined;
  afterEach(async () => {
    ledger?.close();
    ledger = undefined;
    await dir?.cleanup();
  });

  const open = async () => {
    dir = await createTempDir();
    ledger = openLedger(dir.path);
    return ledger;
  };

  it('creates .doki/doki.db at the latest schema version and reopens idempotently', async () => {
    const l = await open();
    l.close();
    ledger = openLedger(dir.path);
    const db = new DatabaseSync(join(dir.path, '.doki', 'doki.db'));
    expect(currentVersion(db)).toBe(LATEST_VERSION);
    db.close();
  });

  it('applies only pending migrations and refuses newer databases', () => {
    const db = new DatabaseSync(':memory:');
    expect(migrate(db, ['CREATE TABLE a (x)'])).toBe(1);
    expect(migrate(db, ['CREATE TABLE a (x)', 'CREATE TABLE b (y)'])).toBe(2);
    expect(() => migrate(db, ['CREATE TABLE a (x)'])).toThrow(/newer than this doki supports/);
    db.close();
  });

  it('rolls back a failing migration', () => {
    const db = new DatabaseSync(':memory:');
    expect(() => migrate(db, ['CREATE TABLE a (x); SELECT * FROM missing'])).toThrow();
    expect(currentVersion(db)).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'a'").get()).toBeUndefined();
    db.close();
  });

  it('stores suites as immutable versions', async () => {
    const l = await open();
    l.saveSuite(suite);
    expect(l.getSuite('bugfix')).toEqual(suite);
    expect(() => l.saveSuite({ ...suite, tasks: [task] })).toThrow(/already exists/);

    const v2: Suite = { ...suite, version: 2, createdAt: '2026-12-18T09:00:00Z', tasks: [task2] };
    l.saveSuite(v2);
    expect(l.getSuite('bugfix')).toEqual(v2);
    expect(l.getSuite('bugfix', 1)).toEqual(suite);
    expect(l.getSuite('missing')).toBeUndefined();
    expect(l.listSuites()).toEqual([{ name: 'bugfix', version: 2, createdAt: v2.createdAt, taskCount: 1 }]);
  });

  it('rejects invalid data before writing', async () => {
    const l = await open();
    expect(() => l.saveSuite({ ...suite, version: 0 })).toThrow(/invalid suite: version/);
    expect(l.listSuites()).toEqual([]);
  });

  it('stores configs by content hash', async () => {
    const l = await open();
    const h1 = l.saveConfig(config, '2026-12-17T09:00:00Z');
    expect(l.saveConfig(config)).toBe(h1);
    const h2 = l.saveConfig({ ...config, model: 'claude-opus-5-5' }, '2026-12-18T09:00:00Z');
    expect(h2).not.toBe(h1);
    expect(l.getConfig('cc')?.hash).toBe(h2);
    expect(l.getConfig('cc', h1)?.config).toEqual(config);
    expect(l.getConfig('nope')).toBeUndefined();

    // Switching back to an earlier version makes it the latest again, keeping its original createdAt.
    expect(l.saveConfig(config, '2026-12-19T09:00:00Z')).toBe(h1);
    expect(l.getConfig('cc')).toEqual({ config, hash: h1, createdAt: '2026-12-17T09:00:00Z' });
  });

  it('writes and queries runs and verdicts', async () => {
    const l = await open();
    l.saveSuite(suite);
    const hash = l.saveConfig(config);
    const r1 = makeRun('r1', hash, { costUsd: 0.2, tokens: { input: 10, output: 5 } });
    const r2 = makeRun('r2', hash, { attempt: 2, startedAt: '2026-12-17T11:00:00Z' });
    const r3 = makeRun('r3', hash, { taskId: task2.id, status: 'timeout' });
    for (const r of [r2, r1, r3]) l.saveRun(r);

    expect(l.getRun('r1')).toEqual(r1);
    expect(l.listRuns({ taskId: task.id }).map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(l.listRuns({ suite: { name: 'bugfix', version: 1 }, configId: 'cc' })).toHaveLength(3);
    expect(l.listRuns({ configId: 'other' })).toEqual([]);

    const verdict: Verdict = { runId: 'r3', passed: false, failures: ['timeout'], warnings: [], metrics: { durationMs: 1000 } };
    l.saveVerdict(verdict);
    expect(l.getVerdict('r3')).toEqual(verdict);
    l.saveVerdict({ ...verdict, failures: ['agent-error'] });
    expect(l.getVerdict('r3')?.failures).toEqual(['agent-error']);
    expect(l.getVerdict('r1')).toBeUndefined();
  });

  it('records which suite version and config hash a run used', async () => {
    const l = await open();
    l.saveSuite(suite);
    const hash = l.saveConfig(config);
    expect(() => l.saveRun(makeRun('r1', 'f'.repeat(64)))).toThrow(/FOREIGN KEY/);
    expect(() => l.saveRun(makeRun('r1', hash, { suite: { name: 'bugfix', version: 9 } }))).toThrow(/FOREIGN KEY/);
    l.saveRun(makeRun('r1', hash));
    expect(() => l.saveRun(makeRun('r1', hash))).toThrow(/UNIQUE/);
    expect(() => l.saveVerdict({ runId: 'ghost', passed: true, failures: [], warnings: [], metrics: { durationMs: 0 } })).toThrow(
      /FOREIGN KEY/,
    );
  });

  it('creates run artifact directories under .doki/runs', async () => {
    const l = await open();
    const id = newRunId(new Date('2026-12-16T08:00:00Z'));
    expect(id).toMatch(/^2026-12-16-[0-9a-f]{6}$/);
    const path = await l.createRunDir(id);
    expect(path).toBe(join(dir.path, '.doki', 'runs', id));
    expect(existsSync(path)).toBe(true);
    expect(() => runDir(dir.path, '../escape')).toThrow(/invalid run id/);
  });
});
