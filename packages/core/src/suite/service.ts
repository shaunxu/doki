import { SUITE_NAME_PATTERN, type Difficulty, type Suite, type TaskType } from '@doki/schema';
import { openLedger } from '../ledger/ledger.ts';
import { existingPaths } from '../git/worktree.ts';
import { inspectCommit, type Candidate } from '../mine/mine.ts';
import type { VerifyResult } from '../verify/verify.ts';
import { draftSuite, manualEntry, moduleOf, nextSuiteVersion, reviewDraft, type Draft, type DraftEntry, type DraftReview } from './draft.ts';
import { tryChangeIdentifiers } from './identifiers.ts';
import { tryExtractInterface } from './interface.ts';
import { LEAK_WARNINGS } from './prompt.ts';
import { loadCandidates, loadDraft, saveCandidates, saveDraft } from './store.ts';
import type { StratifyOptions } from './stratify.ts';

/** Keeps the candidates that passed verification for `suite draft`. Returns how many were stored. */
export async function storeVerified(
  repo: string,
  candidates: readonly Candidate[],
  results: readonly VerifyResult[],
  createdAt = new Date().toISOString(),
): Promise<number> {
  const byCommit = new Map(results.filter((r) => r.accepted).map((r) => [r.commit, r]));
  const verified = candidates.flatMap((c) => {
    const verification = byCommit.get(c.commit);
    return verification ? [{ ...c, verification }] : [];
  });
  await saveCandidates(repo, { version: 1, createdAt, candidates: verified });
  return verified.length;
}

export async function createDraft(
  repo: string,
  options: Omit<StratifyOptions, 'size'> & { size: number; createdAt?: string; replace?: boolean },
): Promise<{ draft: Draft; review: DraftReview; available: number }> {
  if (!options.replace && (await loadDraft(repo)) !== undefined) {
    throw new Error('a draft already exists and may contain your edits; save it first or pass --replace to discard it');
  }
  const store = await loadCandidates(repo);
  if (!store || store.candidates.length === 0) {
    throw new Error('no verified candidates; run "doki mine --verify --test-command <cmd>" first');
  }
  const draft = await draftSuite(store.candidates, {
    ...options,
    createdAt: options.createdAt ?? new Date().toISOString(),
    interfaceOf: (c) =>
      tryExtractInterface(repo, {
        commit: c.commit,
        parent: c.parent!,
        sourceFiles: c.files.filter((f) => f.kind === 'source').map((f) => f.path),
        testFiles: c.verification.testFiles,
      }),
    identifiersOf: (c) =>
      tryChangeIdentifiers(repo, { commit: c.commit, parent: c.parent!, sourceFiles: c.files.filter((f) => f.kind === 'source').map((f) => f.path) }),
  });
  await saveDraft(repo, draft);
  return { draft, review: reviewDraft(draft), available: store.candidates.length };
}

export interface ManualTaskInput {
  commit: string;
  prompt: string;
  testFiles: string[];
  testCommand: string;
  type?: TaskType;
  difficulty?: Difficulty;
  module?: string;
  id?: string;
  /** Extra test-support globs (from doki.config), on top of the built-in patterns. */
  testSupport?: readonly string[];
}

/** Adds a hand-picked task to the draft (creating the draft if needed). Type and difficulty default to mine's guesses. */
export async function addManualTask(repo: string, input: ManualTaskInput): Promise<{ entry: DraftEntry; review: DraftReview }> {
  const info = await inspectCommit(repo, input.commit, input.testSupport ? { testSupport: input.testSupport } : {});
  if (!info.parent) throw new Error(`commit ${input.commit} has no parent to start from`);
  const sourceFiles = info.files.filter((f) => f.kind === 'source').map((f) => f.path);
  const module = input.module ?? moduleOf(info.files);
  const entry = manualEntry({
    commit: info.commit,
    parent: info.parent,
    subject: info.subject,
    date: info.date,
    changedFiles: info.files.map((f) => f.path),
    prompt: input.prompt,
    testFiles: input.testFiles,
    supportFiles: await existingPaths(repo, info.commit, info.files.filter((f) => f.kind === 'test-support').map((f) => f.path)),
    testCommand: input.testCommand,
    type: input.type ?? info.type,
    difficulty: input.difficulty ?? info.difficulty,
    ...(module ? { module } : {}),
    ...(input.id ? { id: input.id } : {}),
    addedIdentifiers: (await tryChangeIdentifiers(repo, { commit: info.commit, parent: info.parent, sourceFiles })).added,
    interface: await tryExtractInterface(repo, {
      commit: info.commit,
      parent: info.parent,
      sourceFiles: info.files.filter((f) => f.kind === 'source').map((f) => f.path),
      testFiles: input.testFiles,
    }),
  });
  const existing = (await loadDraft(repo)) as Partial<Draft> | undefined;
  if (existing !== undefined && (typeof existing !== 'object' || existing === null || !Array.isArray(existing.entries))) {
    throw new Error('the draft file is malformed; fix .doki/draft.json before adding tasks');
  }
  const draft: Draft = {
    version: 1,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    entries: [...(existing?.entries ?? []), entry],
  };
  await saveDraft(repo, draft);
  return { entry, review: reviewDraft(draft) };
}

export async function reviewCurrentDraft(repo: string): Promise<DraftReview> {
  const draft = await loadDraft(repo);
  if (draft === undefined) throw new Error('no draft; run "doki suite draft" or "doki suite add" first');
  return reviewDraft(draft);
}

export class DraftRejectedError extends Error {
  readonly review: DraftReview;
  constructor(message: string, review: DraftReview) {
    super(message);
    this.name = 'DraftRejectedError';
    this.review = review;
  }
}

/**
 * Fixes the current draft as suite `name`. Refuses drafts with errors, and drafts whose
 * prompts may leak the answer unless `force` is set. Saving unchanged tasks is a no-op.
 */
export async function saveDraftAsSuite(
  repo: string,
  name: string,
  options: { force?: boolean; createdAt?: string } = {},
): Promise<{ suite: Suite; changed: boolean; review: DraftReview }> {
  if (!SUITE_NAME_PATTERN.test(name)) throw new Error(`invalid suite name "${name}": use lowercase letters, digits and dashes`);
  const review = await reviewCurrentDraft(repo);
  if (!review.ok) throw new DraftRejectedError('the draft has errors; run "doki suite review" to see them', review);
  const leaks = review.items.filter((item) => item.warnings.some((w) => LEAK_WARNINGS.includes(w.code)));
  if (leaks.length > 0 && !options.force) {
    throw new DraftRejectedError(
      `${leaks.length} prompt(s) may leak the answer (${leaks.map((l) => l.id).join(', ')}); rewrite them or pass --force`,
      review,
    );
  }
  const ledger = openLedger(repo);
  try {
    const result = nextSuiteVersion(ledger.getSuite(name), name, review.tasks, options.createdAt ?? new Date().toISOString());
    if (result.changed) ledger.saveSuite(result.suite);
    return { ...result, review };
  } finally {
    ledger.close();
  }
}

export function listSuites(repo: string): ReturnType<ReturnType<typeof openLedger>['listSuites']> {
  const ledger = openLedger(repo);
  try {
    return ledger.listSuites();
  } finally {
    ledger.close();
  }
}
