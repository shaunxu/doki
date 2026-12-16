import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from './index.ts';

describe('createTempRepo', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  it('creates a repository with the given commits', async () => {
    repo = await createTempRepo([
      { message: 'first', files: { 'a.txt': 'a' } },
      { message: 'second', files: { 'src/b.txt': 'b' } },
    ]);
    const log = await repo.git('log', '--format=%s');
    expect(log.split('\n')).toEqual(['second', 'first']);
  });
});
