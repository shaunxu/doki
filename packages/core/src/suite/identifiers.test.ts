import { describe, expect, it } from 'vitest';
import { addedIdentifiers, isCodeLike, mentionedIdentifiers } from './identifiers.ts';

describe('identifiers', () => {
  it('tells code-like names from words', () => {
    expect(['invalidateQueries', 'UserStore', 'max_retries', 'utf8Decode'].every(isCodeLike)).toBe(true);
    expect(['search', 'User', 'get', 'HTTP', 'a1', 'b4314bf59b80'].some(isCodeLike)).toBe(false);
  });

  it('lists names on added lines that no removed line has', () => {
    const diff = [
      'diff --git a/src/q.ts b/src/q.ts',
      '--- a/src/q.ts',
      '+++ b/src/q.ts',
      '@@ -3 +3,2 @@',
      '-  queryClient.refetchQueries({ queryKey })',
      '+  queryClient.invalidateQueries({ queryKey })',
      '+  // keep the cache warm for retryCount attempts',
    ].join('\n');
    expect(addedIdentifiers(diff)).toEqual(['invalidateQueries', 'retryCount']);
    expect(addedIdentifiers('')).toEqual([]);
  });

  it('finds whole-word mentions only', () => {
    expect(mentionedIdentifiers('改回 invalidateQueries 就好', ['invalidateQueries', 'retryCount'])).toEqual(['invalidateQueries']);
    expect(mentionedIdentifiers('call invalidateQueriesNow', ['invalidateQueries'])).toEqual([]);
  });
});
