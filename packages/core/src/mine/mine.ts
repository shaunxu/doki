import type { Difficulty, TaskType } from '@doki/schema';
import { git } from '../git/git.ts';
import {
  classifyFile,
  globToRegExp,
  guessDifficulty,
  guessTaskType,
  hasUsableDescription,
  isDependencySubject,
  isFormattingSubject,
  pathMatches,
  type FileKind,
} from './classify.ts';

export interface MineThresholds {
  /** Changed lines (added + removed) across source and test files. */
  minLines: number;
  maxLines: number;
  /** Changed source and test files. */
  minFiles: number;
  maxFiles: number;
}

export const DEFAULT_THRESHOLDS: MineThresholds = { minLines: 10, maxLines: 300, minFiles: 1, maxFiles: 8 };

export interface MineOptions {
  /** Lower bound: `6m`, `2w`, `30d`, `1y`, or anything `git log --since` accepts. Omitted scans all history. */
  since?: string;
  until?: string;
  /** Revision to walk from. Defaults to HEAD. */
  rev?: string;
  thresholds?: Partial<MineThresholds>;
  /** Extra globs for files the tests read (fixtures, snapshots, ...), on top of the built-in patterns. */
  testSupport?: readonly string[];
  /** Which parts of the repository tasks may touch. */
  scope?: MineScope;
}

/** Path globs limiting mine to part of a repository, e.g. the packages whose tests can run here. */
export interface MineScope {
  /** Every source and test file must match one of these; empty or absent allows all. */
  include?: readonly string[];
  /** No source or test file may match any of these. */
  exclude?: readonly string[];
}

/** The first path outside the scope, or undefined when all are inside. */
export function outsideScope(paths: readonly string[], scope: MineScope = {}): string | undefined {
  const include = scope.include ?? [];
  const exclude = scope.exclude ?? [];
  return paths.find(
    (p) => (include.length > 0 && !include.some((g) => pathMatches(g, p))) || exclude.some((g) => pathMatches(g, p)),
  );
}

export const EXCLUSION_REASONS = [
  'root-commit',
  'formatting',
  'dependency-update',
  'docs-only',
  'generated-only',
  'no-tests',
  'no-source',
  'too-small',
  'too-large',
  'too-few-files',
  'too-many-files',
  'no-description',
  'out-of-scope',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

export interface ChangedFile {
  path: string;
  kind: FileKind;
  added: number;
  removed: number;
}

export interface Candidate {
  commit: string;
  parent: string | undefined;
  date: string;
  subject: string;
  body: string;
  files: ChangedFile[];
  /** Added + removed lines in source and test files. */
  lines: number;
  /** Number of source and test files changed. */
  fileCount: number;
  type: TaskType;
  difficulty: Difficulty;
  /** Empty when the commit is kept. */
  excluded: { reason: ExclusionReason; detail: string }[];
}

export interface MineResult {
  scanned: number;
  candidates: Candidate[];
}

const RELATIVE = /^(\d+)\s*([dwmy])$/;
const UNITS: Record<string, string> = { d: 'days', w: 'weeks', m: 'months', y: 'years' };

/** Turns `6m` into `6 months ago`; passes other git date expressions through. */
export function toGitDate(input: string): string {
  const match = RELATIVE.exec(input.trim());
  return match ? `${match[1]} ${UNITS[match[2]!]} ago` : input;
}

const RECORD = '\x1e';
const FIELD = '\x1f';

function parseNumstat(text: string, support: readonly RegExp[]): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [added, removed, ...rest] = line.split('\t');
    const path = rest.join('\t');
    if (!path) continue;
    const binary = added === '-' || removed === '-';
    const kind = classifyFile(path, support);
    files.push({
      path,
      // Binary fixtures (images, archives) still travel with the tests.
      kind: binary && kind !== 'test-support' ? 'binary' : kind,
      added: binary ? 0 : Number(added),
      removed: binary ? 0 : Number(removed),
    });
  }
  return files;
}

/** Applies the selection rules to one commit. Exported for unit tests. */
export function evaluate(
  commit: Omit<Candidate, 'lines' | 'fileCount' | 'type' | 'difficulty' | 'excluded'>,
  thresholds: MineThresholds,
  scope?: MineScope,
): Candidate {
  const graded = commit.files.filter((f) => f.kind === 'source' || f.kind === 'test');
  const lines = graded.reduce((sum, f) => sum + f.added + f.removed, 0);
  const fileCount = graded.length;
  const has = (kind: FileKind) => commit.files.some((f) => f.kind === kind);
  const excluded: Candidate['excluded'] = [];
  const exclude = (reason: ExclusionReason, detail: string) => excluded.push({ reason, detail });

  if (!commit.parent) exclude('root-commit', 'the first commit has no parent to start from');
  if (isFormattingSubject(commit.subject)) exclude('formatting', 'message describes a formatting or lint-only change');
  if (has('dependency') || isDependencySubject(commit.subject)) exclude('dependency-update', 'changes dependencies or lockfiles');
  if (commit.files.length > 0 && commit.files.every((f) => f.kind === 'docs')) exclude('docs-only', 'only documentation changed');
  if (!has('source') && has('generated')) exclude('generated-only', 'only generated files changed besides tests');
  if (!has('test')) exclude('no-tests', 'no test files changed, so nothing can grade the run');
  if (has('test') && !has('source')) exclude('no-source', 'only tests changed; the old code would pass them');
  if (lines < thresholds.minLines) exclude('too-small', `${lines} lines < ${thresholds.minLines}`);
  if (lines > thresholds.maxLines) exclude('too-large', `${lines} lines > ${thresholds.maxLines}`);
  if (fileCount < thresholds.minFiles) exclude('too-few-files', `${fileCount} files < ${thresholds.minFiles}`);
  if (fileCount > thresholds.maxFiles) exclude('too-many-files', `${fileCount} files > ${thresholds.maxFiles}`);
  if (!hasUsableDescription(commit.subject, commit.body)) exclude('no-description', 'commit message is too short to draft a prompt from');
  const outside = outsideScope(graded.map((f) => f.path), scope);
  if (outside !== undefined) exclude('out-of-scope', `${outside} is outside the mine include/exclude paths`);

  return {
    ...commit,
    lines,
    fileCount,
    type: guessTaskType(commit.subject),
    difficulty: guessDifficulty(lines, fileCount),
    excluded,
  };
}

const SIZE_REASONS: readonly ExclusionReason[] = ['too-large', 'too-many-files'];

/** Commits that were left out only because they exceed the size limits. */
export interface OversizedSummary {
  count: number;
  /** Smallest and largest change among them, to help pick new limits. */
  lines: { min: number; max: number };
  files: { min: number; max: number };
}

/**
 * Summarises commits excluded for their size alone: they would be candidates under larger limits.
 * Common in histories of squash-merged pull requests. Undefined when there are none.
 */
export function oversizedOnly(candidates: readonly Candidate[]): OversizedSummary | undefined {
  const big = candidates.filter((c) => c.excluded.length > 0 && c.excluded.every((e) => SIZE_REASONS.includes(e.reason)));
  if (big.length === 0) return undefined;
  const range = (values: number[]) => ({ min: Math.min(...values), max: Math.max(...values) });
  return { count: big.length, lines: range(big.map((c) => c.lines)), files: range(big.map((c) => c.fileCount)) };
}

const LOG_ARGS = ['--no-renames', '--numstat', `--format=${RECORD}%H${FIELD}%P${FIELD}%aI${FIELD}%s${FIELD}%b${FIELD}`];

/** Scans non-merge commits and reports which could become tasks, and why the others cannot. Reads git only. */
export async function mine(repo: string, options: MineOptions = {}): Promise<MineResult> {
  const args = ['log', '--no-merges', ...LOG_ARGS];
  if (options.since) args.push(`--since=${toGitDate(options.since)}`);
  if (options.until) args.push(`--until=${toGitDate(options.until)}`);
  args.push(options.rev ?? 'HEAD', '--');
  const candidates = parseLog(await git(repo, args), { ...DEFAULT_THRESHOLDS, ...options.thresholds }, options.testSupport, options.scope);
  return { scanned: candidates.length, candidates };
}

/** One commit evaluated like `mine` does, e.g. for a task entered by hand. */
export async function inspectCommit(
  repo: string,
  rev: string,
  options: Pick<MineOptions, 'thresholds' | 'testSupport'> = {},
): Promise<Candidate> {
  const [candidate] = parseLog(
    await git(repo, ['log', '-1', ...LOG_ARGS, rev, '--']),
    { ...DEFAULT_THRESHOLDS, ...options.thresholds },
    options.testSupport,
  );
  if (!candidate) throw new Error(`unknown commit "${rev}"`);
  return candidate;
}

function parseLog(output: string, thresholds: MineThresholds, testSupport: readonly string[] = [], scope?: MineScope): Candidate[] {
  const support = testSupport.map(globToRegExp);
  const candidates: Candidate[] = [];
  for (const record of output.split(RECORD)) {
    if (!record.trim()) continue;
    const [commit, parents, date, subject, body, numstat] = record.split(FIELD);
    if (!commit) continue;
    candidates.push(
      evaluate(
        {
          commit,
          parent: parents?.split(' ').filter(Boolean)[0],
          date: date ?? '',
          subject: subject ?? '',
          body: (body ?? '').trim(),
          files: parseNumstat(numstat ?? '', support),
        },
        thresholds,
        scope,
      ),
    );
  }
  return candidates;
}
