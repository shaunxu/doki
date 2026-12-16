import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import { createDoki } from './index.ts';

describe('createDoki', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  it('describes the repository', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'a.txt': 'a' } }]);
    const info = await createDoki({ repo: repo.path }).repoInfo();
    expect(info.isGitRepo).toBe(true);
    expect(info.head).toMatch(/^[0-9a-f]{40}$/);
  });

  it('detects installed and missing agents', async () => {
    repo = await createTempRepo();
    const doki = createDoki({
      repo: repo.path,
      adapters: [fakeAdapter(), fakeAdapter({ id: 'missing', binary: 'doki-no-such-binary' })],
    });
    const [installed, missing] = await doki.detectAgents();
    expect(installed).toMatchObject({ id: 'fake', installed: true });
    expect(installed?.version).toMatch(/^v\d+/);
    expect(missing).toEqual({ id: 'missing', displayName: 'Fake Agent', installed: false });
  });
});
