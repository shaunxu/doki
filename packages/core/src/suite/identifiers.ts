import { git } from '../git/git.ts';

const TOKEN = /[A-Za-z_$][\w$]*/g;
/** Most identifiers kept per task, so a huge commit cannot bloat the draft. */
export const MAX_IDENTIFIERS = 300;

/**
 * Whether a token looks like code rather than a word a prompt would use anyway:
 * camelCase or PascalCase with an inner capital, snake_case, or letters with digits.
 */
export function isCodeLike(token: string): boolean {
  if (token.length < 4) return false;
  // Commit ids and other hashes are not names anyone would write in a prompt.
  if (/^[0-9a-f]{7,}$/.test(token)) return false;
  return /[a-z][A-Z]/.test(token) || /[A-Za-z]_[A-Za-z]/.test(token) || /[A-Za-z]\d/.test(token);
}

/**
 * Code-like identifiers on lines a unified diff adds but not on lines it removes, sorted:
 * the names a reference solution introduces or switches to (e.g. `invalidateQueries`).
 */
export function addedIdentifiers(diff: string): string[] {
  const added = new Set<string>();
  const removed = new Set<string>();
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    const target = line.startsWith('+') ? added : line.startsWith('-') ? removed : undefined;
    if (!target) continue;
    for (const [token] of line.slice(1).matchAll(TOKEN)) if (isCodeLike(token)) target.add(token);
  }
  return [...added].filter((t) => !removed.has(t)).sort().slice(0, MAX_IDENTIFIERS);
}

/** Every code-like identifier on lines a unified diff adds, sorted: names the reference solution writes, new or not. */
export function usedIdentifiers(diff: string): string[] {
  const used = new Set<string>();
  for (const line of diff.split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const [token] of line.slice(1).matchAll(TOKEN)) if (isCodeLike(token)) used.add(token);
  }
  return [...used].sort().slice(0, MAX_IDENTIFIERS);
}

/** Which of `names` appear as whole words anywhere in the tree of `commit`. */
export async function existingIdentifiers(repo: string, commit: string, names: readonly string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  let output: string;
  try {
    output = await git(repo, ['grep', '-o', '-h', '-w', '-F', '-I', ...names.flatMap((name) => ['-e', name]), commit]);
  } catch (error) {
    // git grep exits with 1 when nothing matches.
    if ((error as { code?: unknown }).code === 1) return new Set();
    throw error;
  }
  const wanted = new Set(names);
  const found = new Set<string>();
  for (const line of output.split('\n')) {
    const token = line.slice(line.lastIndexOf(':') + 1);
    if (wanted.has(token)) found.add(token);
  }
  return found;
}

/** The identifiers of a reference change. */
export interface ChangeIdentifiers {
  /** Names the change brings into the code base: on added lines, on no removed line, and nowhere in the parent tree. */
  added: string[];
  /** Every name on the change's added lines, including names that already existed (e.g. `invalidateQueries`). */
  used: string[];
}

/**
 * Identifiers of the source changes of `commit`, read from git; none when the diff cannot be read. When the parent
 * tree cannot be searched, `added` keeps every name the diff adds.
 */
export async function tryChangeIdentifiers(
  repo: string,
  source: { commit: string; parent: string; sourceFiles: readonly string[] },
): Promise<ChangeIdentifiers> {
  if (source.sourceFiles.length === 0) return { added: [], used: [] };
  let diff: string;
  try {
    diff = await git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', source.parent, source.commit, '--', ...source.sourceFiles]);
  } catch {
    return { added: [], used: [] };
  }
  const candidates = addedIdentifiers(diff);
  let existing = new Set<string>();
  try {
    existing = await existingIdentifiers(repo, source.parent, candidates);
  } catch {
    // Keep every candidate: a few extra warnings beat a missed leak.
  }
  return { added: candidates.filter((name) => !existing.has(name)), used: usedIdentifiers(diff) };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The identifiers `text` mentions as whole words. */
export function mentionedIdentifiers(text: string, identifiers: readonly string[]): string[] {
  return identifiers.filter((name) => new RegExp(`(^|[^\\w$])${escapeRegExp(name)}([^\\w$]|$)`).test(text));
}
