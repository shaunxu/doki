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

/** Identifiers that the source changes of `commit` add, read from git; none when it cannot be read. */
export async function tryAddedIdentifiers(repo: string, source: { commit: string; parent: string; sourceFiles: readonly string[] }): Promise<string[]> {
  if (source.sourceFiles.length === 0) return [];
  try {
    return addedIdentifiers(await git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', source.parent, source.commit, '--', ...source.sourceFiles]));
  } catch {
    return [];
  }
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The identifiers `text` mentions as whole words. */
export function mentionedIdentifiers(text: string, identifiers: readonly string[]): string[] {
  return identifiers.filter((name) => new RegExp(`(^|[^\\w$])${escapeRegExp(name)}([^\\w$]|$)`).test(text));
}
