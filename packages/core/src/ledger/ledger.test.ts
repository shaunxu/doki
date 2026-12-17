import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfig, Run, Suite, Task, Verdict } from '@doki/schema';
import { createTempDir, type TempDir } from '@doki/testkit';
import { openLedger, type Ledger } from './ledger.ts';
import { LedgerFileError } from './files.ts';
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

  it('stores everything as readable JSON files under .doki', async () => {
    const l = await open();
    l.saveSuite(suite);
    const hash = l.saveConfig(config, '2026-12-17T09:00:00Z');
    l.saveRun(makeRun('r1', hash));
    l.saveVerdict({ runId: 'r1', outcome: 'passed', failures: [], warnings: [], metrics: { durationMs: 1000 } });

    const json = (...p: string[]) => JSON.parse(readFileSync(join(dir.path, '.doki', ...p), 'utf8')) as Record<string, unknown>;
    expect(json('suites', 'bugfix', 'v1.json')).toEqual({ schemaVersion: 1, ...suite });
    expect(json('configs', 'cc.json')).toEqual({
      schemaVersion: 1,
      hash,
      createdAt: '2026-12-17T09:00:00Z',
      savedAt: '2026-12-17T09:00:00Z',
      config,
    });
    expect(json('configs', 'cc', `${hash}.json`)).toEqual(json('configs', 'cc.json'));
    expect(json('runs', 'r1', 'run.json')).toMatchObject({ schemaVersion: 1, id: 'r1' });
    expect(json('runs', 'r1', 'verdict.json')).toMatchObject({ schemaVersion: 1, runId: 'r1', outcome: 'passed' });
    expect(readFileSync(join(dir.path, '.doki', 'suites', 'bugfix', 'v1.json'), 'utf8')).toMatch(/^\{\n  "schemaVersion": 1,\n/);
    // Nothing else is written: no database, no leftover temp files.
    expect(readdirSync(join(dir.path, '.doki')).sort()).toEqual(['configs', 'runs', 'suites']);
    expect(readdirSync(join(dir.path, '.doki', 'suites', 'bugfix'))).toEqual(['v1.json']);
  });

  it('reports the file and field of a hand-edited or corrupt file', async () => {
    const l = await open();
    l.saveSuite(suite);
    const path = join(dir.path, '.doki', 'suites', 'bugfix', 'v1.json');
    const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

    writeFileSync(path, JSON.stringify({ ...data, tasks: [{ ...task, difficulty: 'impossible' }] }));
    expect(() => l.getSuite('bugfix')).toThrow(LedgerFileError);
    expect(() => l.getSuite('bugfix')).toThrow(/suites\/bugfix\/v1\.json: tasks\[0\]\.difficulty/);

    writeFileSync(path, '{ not json');
    expect(() => l.getSuite('bugfix', 1)).toThrow(/v1\.json: not valid JSON/);

    const { schemaVersion: _, ...unversioned } = data;
    writeFileSync(path, JSON.stringify(unversioned));
    expect(() => l.getSuite('bugfix')).toThrow(/missing or invalid "schemaVersion"/);

    writeFileSync(path, JSON.stringify({ ...data, schemaVersion: 99 }));
    expect(() => l.listSuites()).toThrow(/schemaVersion 99 is newer than this doki supports/);

    writeFileSync(path, JSON.stringify({ ...data, version: 2 }));
    expect(() => l.getSuite('bugfix', 1)).toThrow(/holds bugfix@v2, not bugfix@v1/);
  });

  it('rejects a config edited by hand without a new hash', async () => {
    const l = await open();
    l.saveConfig(config);
    const path = join(dir.path, '.doki', 'configs', 'cc.json');
    const data = JSON.parse(readFileSync(path, 'utf8')) as { config: AgentConfig };
    writeFileSync(path, JSON.stringify({ ...data, config: { ...data.config, model: 'other' } }));
    expect(() => l.getConfig('cc')).toThrow(/configs\/cc\.json: config was edited by hand/);
    // Defining it again repairs the current version.
    const hash = l.saveConfig({ ...config, model: 'other' });
    expect(l.getConfig('cc')?.hash).toBe(hash);
  });

  it('ignores unrelated files and directories of runs in progress', async () => {
    const l = await open();
    l.saveSuite(suite);
    await l.createRunDir('in-progress');
    writeFileSync(join(dir.path, '.doki', 'suites', 'bugfix', 'notes.txt'), 'hi');
    writeFileSync(join(dir.path, '.doki', 'suites', '.DS_Store'), '');
    writeFileSync(join(dir.path, '.doki', 'runs', '.DS_Store'), '');
    expect(l.listSuites()).toHaveLength(1);
    expect(l.listRuns()).toEqual([]);
    expect(l.getRun('in-progress')).toBeUndefined();
    expect(l.getRun('../escape')).toBeUndefined();
    expect(l.getSuite('bugfix')).toEqual(suite);
    expect(l.getSuite('../bugfix')).toBeUndefined();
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

    const verdict: Verdict = { runId: 'r3', outcome: 'failed', failures: ['timeout'], warnings: [], metrics: { durationMs: 1000 } };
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
    expect(() => l.saveRun(makeRun('r1', 'f'.repeat(64)))).toThrow(/unknown config cc/);
    expect(() => l.saveRun(makeRun('r1', hash, { suite: { name: 'bugfix', version: 9 } }))).toThrow(/unknown suite bugfix@v9/);
    l.saveRun(makeRun('r1', hash));
    expect(() => l.saveRun(makeRun('r1', hash))).toThrow(/run r1 already exists/);
    expect(() => l.saveVerdict({ runId: 'ghost', outcome: 'passed', failures: [], warnings: [], metrics: { durationMs: 0 } })).toThrow(
      /unknown run ghost/,
    );
  });

  it('stores one baseline per suite, pointing at existing runs', async () => {
    const l = await open();
    l.saveSuite(suite);
    const hash = l.saveConfig(config);
    l.saveRun(makeRun('r1', hash));
    const baseline = { suite: { name: 'bugfix', version: 1 }, configId: 'cc', configHash: hash, createdAt: '2026-12-17T12:00:00Z', runIds: ['r1'] };
    expect(() => l.saveBaseline({ ...baseline, runIds: ['r1', 'ghost'] })).toThrow(/unknown run\(s\): ghost/);
    expect(l.getBaseline('bugfix')).toBeUndefined();
    l.saveBaseline(baseline);
    expect(l.getBaseline('bugfix')).toEqual(baseline);
    expect(existsSync(join(dir.path, '.doki', 'baselines', 'bugfix.json'))).toBe(true);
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
