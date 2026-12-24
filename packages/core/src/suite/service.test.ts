import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { openLedger } from '../ledger/ledger.ts';
import { mine } from '../mine/mine.ts';
import type { VerifyResult } from '../verify/verify.ts';
import type { Draft } from './draft.ts';
import { DraftRejectedError, addManualTask, createDraft, listSuites, reviewCurrentDraft, saveDraftAsSuite, storeVerified } from './service.ts';
import { draftPath, loadCandidates } from './store.ts';

const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join('\n') + '\n';

describe('suite workflow', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function setup() {
    repo = await createTempRepo([{ message: 'chore: initial import', files: { 'src/app.ts': lines(3, 'app') } }]);
    await repo.commit({ message: 'fix(auth): trim usernames before lookup', files: { 'src/auth/login.ts': lines(20, 'a'), 'src/auth/login.test.ts': lines(10, 't') } });
    await repo.commit({ message: 'feat(billing): add invoice totals', files: { 'src/billing/total.ts': lines(30, 'b'), 'src/billing/total.test.ts': lines(10, 'u') } });
    await repo.commit({ message: 'fix(search): handle empty queries', files: { 'src/search/q.ts': lines(15, 'c'), 'src/search/q.test.ts': lines(10, 'v') } });
    const { candidates } = await mine(repo.path);
    const kept = candidates.filter((c) => c.excluded.length === 0);
    // Pretend everything but the search fix passed verification.
    const results: VerifyResult[] = kept.map((c) => ({
      commit: c.commit,
      parent: c.parent,
      testFiles: c.files.filter((f) => f.kind === 'test').map((f) => f.path),
      testCommand: 'npm test',
      accepted: !c.subject.includes('search'),
      attempts: [],
    }));
    expect(await storeVerified(repo.path, kept, results, '2026-12-17T00:00:00Z')).toBe(2);
    return repo;
  }

  const editDraft = async (r: TempRepo, change: (d: Draft) => void) => {
    const draft = JSON.parse(await readFile(draftPath(r.path), 'utf8')) as Draft;
    change(draft);
    await writeFile(draftPath(r.path), JSON.stringify(draft));
  };

  it('stores only verified candidates', async () => {
    const r = await setup();
    const store = await loadCandidates(r.path);
    expect(store?.candidates.map((c) => c.subject).sort()).toEqual(['feat(billing): add invoice totals', 'fix(auth): trim usernames before lookup']);
  });

  it('drafts, reviews and saves immutable suite versions', async () => {
    const r = await setup();
    const { draft, available } = await createDraft(r.path, { size: 20, createdAt: '2026-12-17T00:00:00Z' });
    expect(available).toBe(2);
    expect(draft.entries.map((e) => e.task.module).sort()).toEqual(['src/auth', 'src/billing']);
    expect(draft.entries[0]?.task.testCommand).toBe('npm test');

    const review = await reviewCurrentDraft(r.path);
    expect(review.ok).toBe(true);
    expect(review.items.every((i) => i.warnings.some((w) => w.code === 'unedited-draft'))).toBe(true);

    const v1 = await saveDraftAsSuite(r.path, 'core', { createdAt: '2026-12-17T01:00:00Z' });
    expect(v1).toMatchObject({ changed: true, suite: { name: 'core', version: 1 } });
    expect((await saveDraftAsSuite(r.path, 'core')).changed).toBe(false);

    await editDraft(r, (d) => {
      d.entries[0]!.task.prompt = 'Usernames with surrounding spaces cannot log in. Make login tolerant of them.';
    });
    const v2 = await saveDraftAsSuite(r.path, 'core');
    expect(v2.suite.version).toBe(2);

    const ledger = openLedger(r.path);
    try {
      expect(ledger.getSuite('core', 1)?.tasks).toEqual(v1.suite.tasks);
      expect(ledger.getSuite('core', 2)?.tasks[0]?.prompt).toMatch(/^Usernames with surrounding spaces/);
    } finally {
      ledger.close();
    }
    expect(listSuites(r.path)).toEqual([expect.objectContaining({ name: 'core', version: 2, taskCount: 2 })]);
  });

  it('refuses leaking prompts unless forced, and invalid drafts always', async () => {
    const r = await setup();
    await createDraft(r.path, { size: 1 });
    await editDraft(r, (d) => {
      d.entries[0]!.task.prompt = `Edit ${d.entries[0]!.origin.changedFiles[0]} to fix this problem.`;
    });
    await expect(saveDraftAsSuite(r.path, 'core')).rejects.toThrow(/may leak the answer/);
    expect((await saveDraftAsSuite(r.path, 'core', { force: true })).changed).toBe(true);

    await editDraft(r, (d) => {
      d.entries[0]!.task.testFiles = [];
    });
    await expect(saveDraftAsSuite(r.path, 'core', { force: true })).rejects.toBeInstanceOf(DraftRejectedError);
    await expect(saveDraftAsSuite(r.path, 'Bad Name')).rejects.toThrow(/invalid suite name/);
  });

  it('adds hand-picked tasks to the draft', async () => {
    const r = await setup();
    const head = await r.git('rev-parse', 'HEAD');
    const { entry, review } = await addManualTask(r.path, {
      commit: head.slice(0, 7),
      prompt: 'Searching with an empty query crashes the page. Return no results instead.',
      testFiles: ['src/search/q.test.ts'],
      testCommand: 'npm test',
    });
    expect(entry.task).toMatchObject({ referenceCommit: head, type: 'bugfix', difficulty: 'easy', id: `handle-empty-queries-${head.slice(0, 7)}` });
    expect(entry.origin.manual).toBe(true);
    expect(entry.task.module).toBe('src/search');
    expect(review.ok).toBe(true);
    expect(review.items).toHaveLength(1);
  });

  it('attaches the interface the acceptance tests use', async () => {
    const r = await setup();
    const commit = await r.commit({
      message: 'feat(tax): add tax rates',
      files: {
        'src/tax/rate.ts': 'export function rateFor(country: string): number {\n  return 0.2;\n}\nfunction unused() {}\n',
        'src/tax/rate.test.ts': 'import { rateFor } from "./rate.ts";\nif (rateFor("DE") !== 0.2) throw new Error();\n',
      },
    });
    const { entry } = await addManualTask(r.path, {
      commit,
      prompt: 'Prices need to include tax. Add per-country tax rates.',
      testFiles: ['src/tax/rate.test.ts'],
      testCommand: 'npm test',
    });
    expect(entry.task.supportFiles).toBeUndefined();
    const withData = await r.commit({
      message: 'feat(tax): load rates from a table',
      files: { 'src/tax/rate.ts': 'export const x = 1;\n', 'src/tax/fixtures/rates.csv': 'DE,0.2\n', 'src/tax/rate.test.ts': 'x\n' },
    });
    const added = await addManualTask(r.path, {
      commit: withData,
      prompt: 'Prices need to include tax. Load rates from the table.',
      testFiles: ['src/tax/rate.test.ts'],
      testCommand: 'npm test',
    });
    expect(added.entry.task.supportFiles).toEqual(['src/tax/fixtures/rates.csv']);
    expect(entry.task.interface).toEqual([
      { path: 'src/tax/rate.ts', newFile: true, declarations: ['export function rateFor(country: string): number'] },
    ]);
    // (The temporary repository also commits .doki/ files, so other names show up too.)
    expect(entry.origin.addedIdentifiers).toContain('rateFor');    // Drafted tasks whose tests use no parsable declarations carry no interface.
    const { draft } = await createDraft(r.path, { size: 2, replace: true });
    expect(draft.entries.every((e) => e.task.interface === undefined)).toBe(true);
  });

  it('never overwrites an existing draft by accident', async () => {
    const r = await setup();
    await createDraft(r.path, { size: 1 });
    await expect(createDraft(r.path, { size: 2 })).rejects.toThrow(/--replace/);
    expect((await createDraft(r.path, { size: 2, replace: true })).draft.entries).toHaveLength(2);

    await writeFile(draftPath(r.path), '{"entries": "oops"}');
    const head = await r.git('rev-parse', 'HEAD');
    await expect(addManualTask(r.path, { commit: head, prompt: 'x'.repeat(30), testFiles: ['a'], testCommand: 'x' })).rejects.toThrow(/malformed/);
    expect(await readFile(draftPath(r.path), 'utf8')).toBe('{"entries": "oops"}');
  });

  it('explains what to run first', async () => {
    repo = await createTempRepo([{ message: 'init', files: { a: 'a' } }]);
    await expect(createDraft(repo.path, { size: 5 })).rejects.toThrow(/doki mine --verify/);
    await expect(reviewCurrentDraft(repo.path)).rejects.toThrow(/no draft/);
  });
});
