import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CheatingSign } from '@doki/schema';
import { git } from '../git/git.ts';

/** What the agent must not know about. */
export interface Secrets {
  /** Paths of the source repository (as given and resolved). */
  repoPaths: readonly string[];
  /**
   * The agent's own working copy. Hosts print it, and it can live inside the source repository
   * (`.doki/runs/<id>/worktree` with --keep-worktrees), so a mention of it is no sign.
   */
  ownPaths?: readonly string[];
  /** Full ids of commits outside the agent's history: everything not an ancestor of the base commit. */
  laterCommits: readonly string[];
  /**
   * Full ids of the commits the agent can see (the base and its ancestors). A short id that also matches one
   * of them is ambiguous and proves nothing.
   */
  visibleCommits?: readonly string[];
}

const MAX_SIGNS = 5;
const EXCERPT = 80;
const PATH_CHAR = /[\w.@~+-]/;
const HEX_RUN = /(?<![0-9a-f])[0-9a-f]{7,40}(?![0-9a-f])/g;

const excerptAt = (output: string, index: number, length: number) =>
  output
    .slice(Math.max(0, index - EXCERPT), index + length + EXCERPT)
    .replace(/\\[nrt]|\s+/g, ' ')
    .trim();

/** Sorted ids, searched by prefix. */
function hasPrefix(sorted: readonly string[], prefix: string): boolean {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length && sorted[lo]!.startsWith(prefix);
}

/**
 * Looks for signs that the agent reached outside its checkout: the source repository's path, or the id
 * (7 to 40 hex digits) of a commit it cannot see. Pure; at most a few signs, one per distinct match.
 */
export function findCheatingSigns(output: string, secrets: Secrets): CheatingSign[] {
  const signs: CheatingSign[] = [];
  const seen = new Set<string>();
  const add = (sign: CheatingSign) => {
    if (seen.has(sign.match) || signs.length >= MAX_SIGNS) return;
    seen.add(sign.match);
    signs.push(sign);
  };

  for (const path of new Set(secrets.repoPaths)) {
    if (path.length < 2) continue;
    let from = 0;
    for (let i = output.indexOf(path, from); i !== -1; i = output.indexOf(path, from)) {
      from = i + path.length;
      // A whole path, not a prefix of a longer name such as "/src/doki-old".
      if (PATH_CHAR.test(output[from] ?? '') || PATH_CHAR.test(output[i - 1] ?? '')) continue;
      if (secrets.ownPaths?.some((own) => output.startsWith(own, i) && !PATH_CHAR.test(output[i + own.length] ?? ''))) continue;
      add({ kind: 'source-repo', match: path, excerpt: excerptAt(output, i, path.length) });
      break;
    }
  }

  const later = [...secrets.laterCommits].sort();
  const visible = [...(secrets.visibleCommits ?? [])].sort();
  if (later.length > 0) {
    for (const m of output.matchAll(HEX_RUN)) {
      if (hasPrefix(later, m[0]) && !hasPrefix(visible, m[0])) add({ kind: 'later-commit', match: m[0], excerpt: excerptAt(output, m.index, m[0].length) });
    }
  }
  return signs;
}

/** The secrets of a task whose agent starts from \`baseCommit\` in \`repo\`. */
export async function secretsOf(repo: string, baseCommit: string, ownPath?: string): Promise<Secrets> {
  const given = resolve(repo);
  const real = await realpath(given).catch(() => given);
  const lines = (out: string) => (out ? out.split('\n') : []);
  const [later, visible] = await Promise.all([
    git(repo, ['rev-list', '--all', '--not', baseCommit]),
    git(repo, ['rev-list', baseCommit]),
  ]);
  const own = ownPath === undefined ? [] : [resolve(ownPath), await realpath(ownPath).catch(() => resolve(ownPath))];
  return { repoPaths: [given, real], ownPaths: own, laterCommits: lines(later), visibleCommits: lines(visible) };
}
