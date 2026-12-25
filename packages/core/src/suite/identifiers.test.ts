import { createTempRepo, type TempRepo } from '@doki/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { git } from '../git/git.ts';
import { addedIdentifiers, existingIdentifiers, isCodeLike, mentionedIdentifiers, tryChangeIdentifiers, usedIdentifiers } from './identifiers.ts';

describe('identifiers', () => {
  it('tells code-like names from words', () => {
    expect(['invalidateQueries', 'UserStore', 'max_retries', 'utf8Decode'].every(isCodeLike)).toBe(true);
    expect(['search', 'User', 'get', 'HTTP', 'a1', 'b4314bf59b80'].some(isCodeLike)).toBe(false);
  });

  const diff = [
    'diff --git a/src/q.ts b/src/q.ts',
    '--- a/src/q.ts',
    '+++ b/src/q.ts',
    '@@ -3 +3,2 @@',
    '-  queryClient.refetchQueries({ queryKey })',
    '+  queryClient.invalidateQueries({ queryKey })',
    '+  // keep the cache warm for retryCount attempts',
  ].join('\n');

  it('lists names on added lines that no removed line has', () => {
    expect(addedIdentifiers(diff)).toEqual(['invalidateQueries', 'retryCount']);
    expect(addedIdentifiers('')).toEqual([]);
  });

  it('lists every name on added lines, also those on removed lines', () => {
    expect(usedIdentifiers(diff)).toEqual(['invalidateQueries', 'queryClient', 'queryKey', 'retryCount']);
    expect(usedIdentifiers('+++ b/src/fooBar.ts')).toEqual([]);
  });

  it('finds whole-word mentions only', () => {
    expect(mentionedIdentifiers('改回 invalidateQueries 就好', ['invalidateQueries', 'retryCount'])).toEqual(['invalidateQueries']);
    expect(mentionedIdentifiers('call invalidateQueriesNow', ['invalidateQueries'])).toEqual([]);
  });
});

describe('identifiers of a commit', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  const head = async (r: TempRepo) => git(r.path, ['rev-parse', 'HEAD']);

  it('counts only names new to the code base as added, and every written name as used', async () => {
    repo = await createTempRepo([
      {
        message: 'init',
        files: {
          'src/peek.ts': 'export function IssuePeekProvider() {}\n',
          'src/list.ts': 'export function refreshList(client) {\n  client.resetQueries();\n}\n// see invalidateQueries\n',
        },
      },
    ]);
    const parent = await head(repo);
    await repo.commit({
      message: 'fix: keep list data',
      files: {
        'src/list.ts': 'import { IssuePeekProvider } from "./peek.ts";\nexport function refreshList(client) {\n  client.invalidateQueries();\n  keepPreviousRows(client);\n}\n// see invalidateQueries\n',
      },
    });
    const commit = await head(repo);

    expect(await existingIdentifiers(repo.path, parent, ['IssuePeekProvider', 'keepPreviousRows', 'invalidateQueries'])).toEqual(
      new Set(['IssuePeekProvider', 'invalidateQueries']),
    );
    expect(await existingIdentifiers(repo.path, parent, ['nowhereToBeFound'])).toEqual(new Set());
    // Substrings are not whole words.
    expect(await existingIdentifiers(repo.path, parent, ['PeekProvider'])).toEqual(new Set());

    const ids = await tryChangeIdentifiers(repo.path, { commit, parent, sourceFiles: ['src/list.ts'] });
    // IssuePeekProvider and invalidateQueries already existed: pointing to them is not a leak by itself.
    expect(ids.added).toEqual(['keepPreviousRows']);
    expect(ids.used).toEqual(expect.arrayContaining(['IssuePeekProvider', 'invalidateQueries', 'keepPreviousRows']));
    // Unchanged lines do not count.
    expect(ids.used).not.toContain('refreshList');
  });

  it('reads nothing when the diff cannot be read', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'src/a.ts': 'export const fooBar = 1;\n' } }]);
    expect(await tryChangeIdentifiers(repo.path, { commit: 'nope', parent: 'nope', sourceFiles: ['src/a.ts'] })).toEqual({ added: [], used: [] });
    expect(await tryChangeIdentifiers(repo.path, { commit: 'HEAD', parent: 'HEAD', sourceFiles: [] })).toEqual({ added: [], used: [] });
  });
});
