import type { Difficulty, TaskType } from '@doki/schema';

export const FILE_KINDS = ['source', 'test', 'test-support', 'docs', 'ci', 'dependency', 'generated', 'binary'] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/** Test files by name, wherever they live. */
const TEST_FILE_PATTERNS = [/\.(test|spec)\.[^./]+$/, /_test\.[^./]+$/, /(^|\/)test_[^/]+\.py$/, /Tests?\.(java|kt|cs|swift)$/];
/** Anything else under a test directory. */
const TEST_DIR_PATTERN = /(^|\/)(test|tests|__tests__|spec|specs)\//;
/**
 * Data the tests read but that is not a test itself: fixtures, snapshots, mocks. It belongs to the
 * acceptance tests (copied in with them, hidden from the agent) and is never passed to the test command.
 */
export const TEST_SUPPORT_PATTERNS: readonly RegExp[] = [
  /(^|\/)(fixtures?|__fixtures__|__snapshots__|__mocks__|testdata|test-data|test_data)\//,
  /\.snap$/,
];
const DOC_PATTERNS = [/\.(md|mdx|rst|adoc|txt)$/i, /(^|\/)docs?\//, /(^|\/)(LICENSE|CHANGELOG|AUTHORS)[^/]*$/i];
const CI_PATTERNS = [/(^|\/)\.(github|gitlab|circleci|husky)\//, /(^|\/)\.gitlab-ci\.yml$/, /(^|\/)Jenkinsfile$/];
const DEPENDENCY_FILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'Cargo.lock',
  'go.sum',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'Gemfile.lock',
  'composer.lock',
]);
const GENERATED_PATTERNS = [
  /(^|\/)(dist|build|out|vendor|node_modules|__generated__|generated)\//,
  /\.min\.(js|css)$/,
  /\.(generated|gen)\.[^./]+$/,
  /\.pb\.go$/,
  /_pb2(_grpc)?\.py$/,
];

/**
 * A glob for extra test-support paths (from `testSupport` in doki.config) as a regular expression:
 * `*` matches within one path segment, `**` across segments, `?` one character; the whole path must match.
 */
export function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (ch === '*') source += '[^/]*';
    else if (ch === '?') source += '[^/]';
    else source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** A directory glob without a trailing `/` or `/**`, so `web`, `web/` and `web/**` all name the directory. */
const directoryGlob = (glob: string) => glob.replace(/(\/\*\*)+\/?$|\/+$/, '');

/**
 * The leading directory of `path` that `glob` matches, shortest first: `packages/*` gives `packages/a`
 * for `packages/a/src/x.test.ts`. Undefined when no directory of the path matches.
 */
export function matchDirectory(glob: string, path: string): string | undefined {
  const pattern = globToRegExp(directoryGlob(glob));
  const segments = path.split('/');
  for (let i = 1; i < segments.length; i++) {
    const dir = segments.slice(0, i).join('/');
    if (pattern.test(dir)) return dir;
  }
  return undefined;
}

/** Whether `path` matches `glob` itself or lies under a directory it matches. */
export const pathMatches = (glob: string, path: string): boolean =>
  globToRegExp(glob).test(path) || matchDirectory(glob, path) !== undefined;

/**
 * Classifies a changed path. `binary` is decided by the caller from numstat.
 * `extraSupport` adds test-support patterns, e.g. from `globToRegExp`.
 */
export function classifyFile(path: string, extraSupport: readonly RegExp[] = []): Exclude<FileKind, 'binary'> {
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (DEPENDENCY_FILES.has(base)) return 'dependency';
  if (GENERATED_PATTERNS.some((p) => p.test(path))) return 'generated';
  if (CI_PATTERNS.some((p) => p.test(path))) return 'ci';
  if (TEST_FILE_PATTERNS.some((p) => p.test(path))) return 'test';
  if (TEST_SUPPORT_PATTERNS.some((p) => p.test(path)) || extraSupport.some((p) => p.test(path))) return 'test-support';
  if (TEST_DIR_PATTERN.test(path)) return 'test';
  if (DOC_PATTERNS.some((p) => p.test(path))) return 'docs';
  return 'source';
}

const FORMATTING_SUBJECT =
  /^(style(\(.+\))?!?:|(chore(\(.+\))?!?:\s*)?(re-?format|run prettier|apply prettier|prettier|format code|fix lint|lint fix|fix whitespace)\b)/i;
const DEPENDENCY_SUBJECT = /^(build|chore)\(deps(-dev)?\)!?:|^bump |\b(bump|upgrade|update)\b.*\b(dependenc(y|ies)|deps)\b/i;
const GENERIC_SUBJECTS = new Set(['fix', 'fixes', 'fix bug', 'bug fix', 'bugfix', 'update', 'updates', 'wip', 'changes', 'misc', 'tmp', 'test', 'tests', 'cleanup']);

/** Only the subject is checked: bodies often mention formatting or versions in passing. */
export const isFormattingSubject = (subject: string): boolean => FORMATTING_SUBJECT.test(subject.trim());
export const isDependencySubject = (subject: string): boolean => DEPENDENCY_SUBJECT.test(subject.trim());

/** A message is usable as a prompt draft if it says more than a generic one-liner. */
export function hasUsableDescription(subject: string, body: string): boolean {
  const text = subject.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '').trim().toLowerCase().replace(/[.!]+$/, '');
  if (body.trim().length >= 20) return true;
  return text.length >= 10 && !GENERIC_SUBJECTS.has(text);
}

/** Best guess of the task type from a commit message; the user can correct it later. */
export function guessTaskType(subject: string): TaskType {
  const s = subject.toLowerCase();
  const conventional = /^([a-z]+)(\([^)]*\))?!?:/.exec(s)?.[1];
  if (conventional === 'fix') return 'bugfix';
  if (conventional === 'feat') return 'feature';
  if (conventional === 'refactor' || conventional === 'perf') return 'refactor';
  if (conventional === 'test') return 'test';
  if (conventional) return 'other';
  if (/\b(fix|fixes|fixed|bug|crash|error|issue|regression)\b/.test(s)) return 'bugfix';
  if (/\b(add|adds|added|implement|support|introduce|new)\b/.test(s)) return 'feature';
  if (/\b(refactor|restructure|extract|rename|simplify|clean ?up)\b/.test(s)) return 'refactor';
  return 'other';
}

/** Difficulty from change size: small and focused is easy, large or spread out is hard. */
export function guessDifficulty(lines: number, files: number): Difficulty {
  if (lines <= 50 && files <= 2) return 'easy';
  if (lines > 150 || files > 5) return 'hard';
  return 'medium';
}
