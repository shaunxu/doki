import {
  validateTask,
  type Difficulty,
  type Suite,
  type Task,
  type TaskInterface,
  type TaskType,
  type ValidationIssue,
} from '@doki/schema';
import type { Candidate, ChangedFile } from '../mine/mine.ts';
import { canonicalJson } from '../util/hash.ts';
import type { VerifyResult } from '../verify/verify.ts';
import type { ChangeIdentifiers } from './identifiers.ts';
import { checkPrompt, draftPrompt, type PromptWarning } from './prompt.ts';
import { stratify, type StratifyOptions } from './stratify.ts';

/** A mined candidate that passed the fail-to-pass check. */
export interface VerifiedCandidate extends Candidate {
  verification: VerifyResult;
}

export interface CandidateStore {
  version: 1;
  createdAt: string;
  candidates: VerifiedCandidate[];
}

/** Where the task came from, kept next to it in the draft so review can check for leaks. */
export interface DraftOrigin {
  subject: string;
  date: string;
  /** The generated prompt, to tell whether the user has rewritten it. */
  draftPrompt: string;
  /** Files the reference commit changed. */
  changedFiles: string[];
  /**
   * Code-like identifiers the reference change brings into the code base (not in the parent tree); a prompt naming
   * one may give the answer away.
   */
  addedIdentifiers?: string[];
  manual?: boolean;
}

export interface DraftEntry {
  task: Task;
  origin: DraftOrigin;
}

export interface Draft {
  version: 1;
  createdAt: string;
  entries: DraftEntry[];
}

/** The code area of a change: the directory of its most-changed source file. */
export function moduleOf(files: readonly ChangedFile[]): string | undefined {
  const sources = files.filter((f) => f.kind === 'source');
  if (sources.length === 0) return undefined;
  const top = sources.reduce((a, b) => (b.added + b.removed > a.added + a.removed ? b : a));
  const slash = top.path.lastIndexOf('/');
  return slash > 0 ? top.path.slice(0, slash) : undefined;
}

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

/** Path segments that say nothing about what a module does. */
const GENERIC_SEGMENTS = new Set(['src', 'lib', 'app', 'apps', 'packages', 'pkg', 'internal', 'components', 'features', 'modules', 'source']);

/** Ticket and pull request references: `#RP-478`, `REP-12`, `[ABC-3]`, `(#1813)`, `#42`. */
const TICKET_REF = /\[?#?\b[A-Z][A-Z0-9]*-\d+\b\]?|\(#\d+\)|#\d+\b/g;

/**
 * The words of a subject that can name a task: without its conventional-commit prefix and ticket references,
 * and only when it is mostly written in ASCII. A Chinese subject with a few English words (`IM`, `Agent`)
 * would give an id made of those stray words.
 */
function subjectWords(subject: string): string {
  const text = subject.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '').replace(TICKET_REF, ' ');
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  const ascii = text.match(/[A-Za-z0-9]/g)?.length ?? 0;
  return letters > 0 && ascii * 2 >= letters ? text : '';
}

/**
 * A readable, unique task id such as `trim-usernames-before-lookup-a1b2c3d`. Ticket numbers are left out. When the
 * subject is not mostly ASCII words (e.g. a Chinese commit message), the module the change touches names it
 * instead: `mobile-work-home-a1b2c3d` for `mobile/src/work/home`.
 */
export function taskId(subject: string, commit: string, module?: string): string {
  const fromSubject = slugify(subjectWords(subject));
  const fromModule = module ? slugify(module.split('/').filter((s) => !GENERIC_SEGMENTS.has(s.toLowerCase())).join('-')) : '';
  const slug = fromSubject || fromModule;
  return slug ? `${slug}-${commit.slice(0, 7)}` : commit.slice(0, 7);
}

/**
 * The drafted prompt drops every line of the commit message that names code the reference change writes
 * (`identifiers.used`), new or not: "switch back to invalidateQueries" gives the answer away even though
 * `invalidateQueries` already existed. Review only flags names new to the code base (`identifiers.added`), since
 * a prompt the user wrote may well point to existing code to reuse.
 */
export function entryFromCandidate(
  candidate: VerifiedCandidate,
  iface: TaskInterface[] = [],
  identifiers: ChangeIdentifiers = { added: [], used: [] },
): DraftEntry {
  const prompt = draftPrompt(candidate.subject, candidate.body, candidate.files.map((f) => f.path), identifiers.used);
  const module = moduleOf(candidate.files);
  return {
    task: {
      id: taskId(candidate.subject, candidate.commit, module),
      baseCommit: candidate.parent ?? '',
      referenceCommit: candidate.commit,
      prompt,
      type: candidate.type,
      difficulty: candidate.difficulty,
      ...(module ? { module } : {}),
      ...(iface.length > 0 ? { interface: iface } : {}),
      testFiles: candidate.verification.testFiles,
      ...(candidate.verification.supportFiles?.length ? { supportFiles: candidate.verification.supportFiles } : {}),
      testCommand: candidate.verification.testCommand,
    },
    origin: {
      subject: candidate.subject,
      date: candidate.date,
      draftPrompt: prompt,
      changedFiles: candidate.files.map((f) => f.path),
      ...(identifiers.added.length > 0 ? { addedIdentifiers: identifiers.added } : {}),
    },
  };
}

export interface ManualEntryInput {
  commit: string;
  parent: string;
  subject: string;
  date: string;
  changedFiles: string[];
  prompt: string;
  testFiles: string[];
  testCommand: string;
  type: TaskType;
  difficulty: Difficulty;
  module?: string;
  id?: string;
  interface?: TaskInterface[];
  supportFiles?: string[];
  addedIdentifiers?: string[];
}

export function manualEntry(input: ManualEntryInput): DraftEntry {
  return {
    task: {
      id: input.id ?? taskId(input.subject, input.commit, input.module),
      baseCommit: input.parent,
      referenceCommit: input.commit,
      prompt: input.prompt,
      type: input.type,
      difficulty: input.difficulty,
      ...(input.module ? { module: input.module } : {}),
      ...(input.interface && input.interface.length > 0 ? { interface: input.interface } : {}),
      testFiles: input.testFiles,
      ...(input.supportFiles?.length ? { supportFiles: input.supportFiles } : {}),
      testCommand: input.testCommand,
    },
    origin: {
      subject: input.subject,
      date: input.date,
      draftPrompt: '',
      changedFiles: input.changedFiles,
      ...(input.addedIdentifiers?.length ? { addedIdentifiers: input.addedIdentifiers } : {}),
      manual: true,
    },
  };
}

/**
 * Picks a balanced set of verified candidates and turns them into draft tasks.
 * `interfaceOf` supplies each pick's interface (read from git by the caller).
 */
export async function draftSuite(
  candidates: readonly VerifiedCandidate[],
  options: StratifyOptions & {
    createdAt: string;
    interfaceOf?: (candidate: VerifiedCandidate) => Promise<TaskInterface[]>;
    /** Identifiers of each pick's reference change (read from git by the caller). */
    identifiersOf?: (candidate: VerifiedCandidate) => Promise<ChangeIdentifiers>;
  },
): Promise<Draft> {
  const pool = candidates
    .filter((c) => c.verification.accepted && c.parent)
    .map((c) => ({ candidate: c, type: c.type, difficulty: c.difficulty, module: moduleOf(c.files), date: c.date }));
  const picked = stratify(pool, options);
  const entries = await Promise.all(
    picked.map(async (p) =>
      entryFromCandidate(p.candidate, (await options.interfaceOf?.(p.candidate)) ?? [], await options.identifiersOf?.(p.candidate)),
    ),
  );
  return { version: 1, createdAt: options.createdAt, entries };
}

export interface ReviewItem {
  id: string;
  errors: ValidationIssue[];
  warnings: PromptWarning[];
}

export interface DraftReview {
  /** No errors anywhere; warnings may remain. */
  ok: boolean;
  /** Problems with the draft file itself. */
  errors: ValidationIssue[];
  items: ReviewItem[];
  tasks: Task[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates a (possibly hand-edited) draft and checks every prompt for leaks. */
export function reviewDraft(input: unknown): DraftReview {
  if (!isRecord(input) || !Array.isArray(input['entries'])) {
    return { ok: false, errors: [{ path: 'entries', message: 'expected an array of draft entries' }], items: [], tasks: [] };
  }
  const errors: ValidationIssue[] = [];
  if ((input['entries'] as unknown[]).length === 0) errors.push({ path: 'entries', message: 'must not be empty' });

  const seen = new Set<string>();
  const items: ReviewItem[] = [];
  const tasks: Task[] = [];
  (input['entries'] as unknown[]).forEach((entry, i) => {
    const raw = isRecord(entry) ? entry['task'] : undefined;
    const origin = isRecord(entry) && isRecord(entry['origin']) ? entry['origin'] : {};
    const result = validateTask(raw);
    const id = isRecord(raw) && typeof raw['id'] === 'string' ? raw['id'] : `entries[${i}]`;
    const itemErrors = result.ok ? [] : result.issues.map((issue) => ({ ...issue, path: `task.${issue.path}` }));
    if (result.ok) {
      if (seen.has(result.value.id)) itemErrors.push({ path: 'task.id', message: `duplicate task id "${result.value.id}"` });
      seen.add(result.value.id);
      tasks.push(result.value);
    }
    const prompt = isRecord(raw) && typeof raw['prompt'] === 'string' ? raw['prompt'] : '';
    const changed = Array.isArray(origin['changedFiles']) ? origin['changedFiles'].filter((f): f is string => typeof f === 'string') : [];
    const draft = typeof origin['draftPrompt'] === 'string' && origin['draftPrompt'] ? origin['draftPrompt'] : undefined;
    const identifiers = Array.isArray(origin['addedIdentifiers'])
      ? origin['addedIdentifiers'].filter((f): f is string => typeof f === 'string')
      : [];
    const context = {
      ...(draft !== undefined ? { draft } : {}),
      addedIdentifiers: identifiers,
      ...(result.ok && result.value.interface ? { interface: result.value.interface } : {}),
    };
    items.push({ id, errors: itemErrors, warnings: checkPrompt(prompt, changed, context) });
  });

  const ok = errors.length === 0 && items.every((item) => item.errors.length === 0);
  return { ok, errors, items, tasks };
}

/** Key order does not matter: hand-edited drafts may reorder fields. */
const sameTasks = (a: readonly Task[], b: readonly Task[]) => canonicalJson(a) === canonicalJson(b);

/**
 * The suite to store for `name`: version 1 if new, the next version if the tasks changed,
 * or the existing latest version unchanged. Published versions are never modified.
 */
export function nextSuiteVersion(
  latest: Suite | undefined,
  name: string,
  tasks: readonly Task[],
  createdAt: string,
): { suite: Suite; changed: boolean } {
  if (latest && sameTasks(latest.tasks, tasks)) return { suite: latest, changed: false };
  return { suite: { name, version: (latest?.version ?? 0) + 1, createdAt, tasks: [...tasks] }, changed: true };
}
