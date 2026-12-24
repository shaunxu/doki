import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { mine, oversizedOnly, toGitDate, type Candidate } from './mine.ts';

const lines = (n: number, tag = 'x') => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join('\n') + '\n';

describe('mine', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  const setup = async () => {
    repo = await createTempRepo([{ message: 'chore: initial import', files: { 'src/app.ts': lines(5), 'README.md': '# app\n' } }]);
    return repo;
  };
  const find = (result: { candidates: Candidate[] }, subject: string) => {
    const c = result.candidates.find((x) => x.subject === subject);
    if (!c) throw new Error(`no candidate "${subject}"`);
    return c;
  };
  const reasons = (c: Candidate) => c.excluded.map((e) => e.reason);

  it('keeps a commit that changes source and tests at a moderate size', async () => {
    const r = await setup();
    const sha = await r.commit({
      message: 'fix(auth): trim usernames before lookup',
      files: { 'src/auth.ts': lines(20, 'a'), 'src/auth.test.ts': lines(15, 't') },
    });
    const result = await mine(r.path);
    const c = find(result, 'fix(auth): trim usernames before lookup');
    expect(c).toMatchObject({ commit: sha, lines: 35, fileCount: 2, type: 'bugfix', difficulty: 'easy', excluded: [] });
    expect(c.parent).toMatch(/^[0-9a-f]{40}$/);
    expect(c.files.map((f) => [f.path, f.kind])).toEqual([
      ['src/auth.test.ts', 'test'],
      ['src/auth.ts', 'source'],
    ]);
  });

  it('treats fixtures and snapshots as test support, binary or not, plus configured globs', async () => {
    const r = await setup();
    await r.commit({
      message: 'feat(parse): read recorded output',
      files: {
        'src/parse.ts': lines(20),
        'src/parse.test.ts': lines(10),
        'src/fixtures/out.jsonl': lines(200),
        'src/fixtures/logo.bin': 'PNG\0\x01\x02',
        'golden/expected.txt': lines(5),
      },
    });
    const result = await mine(r.path, { testSupport: ['golden/**'] });
    const c = find(result, 'feat(parse): read recorded output');
    expect(c.files.map((f) => [f.path, f.kind])).toEqual([
      ['golden/expected.txt', 'test-support'],
      ['src/fixtures/logo.bin', 'test-support'],
      ['src/fixtures/out.jsonl', 'test-support'],
      ['src/parse.test.ts', 'test'],
      ['src/parse.ts', 'source'],
    ]);
    // Test data does not count towards the size of the change.
    expect(c).toMatchObject({ lines: 30, fileCount: 2, excluded: [] });
  });

  it('summarises commits left out only for their size', async () => {
    const r = await setup();
    await r.commit({ message: 'feat: big feature one', files: { 'src/a.ts': lines(400), 'src/a.test.ts': lines(20) } });
    await r.commit({ message: 'feat: big feature two', files: { 'src/b.ts': lines(500), 'src/b.test.ts': lines(30) } });
    await r.commit({ message: 'feat: big without tests', files: { 'src/c.ts': lines(900) } });
    const result = await mine(r.path);
    // The commit without tests would not qualify at any size, so it is not counted.
    expect(oversizedOnly(result.candidates)).toEqual({ count: 2, lines: { min: 420, max: 530 }, files: { min: 2, max: 2 } });
    expect(oversizedOnly((await mine(r.path, { thresholds: { maxLines: 1000 } })).candidates)).toBeUndefined();
  });

  it('applies each exclusion rule', async () => {
    const r = await setup();
    await r.commit({ message: 'feat: add search without tests', files: { 'src/search.ts': lines(30) } });
    await r.commit({ message: 'test: cover the search module', files: { 'src/app.test.ts': lines(30) } });
    await r.commit({ message: 'docs: explain the search feature', files: { 'docs/search.md': lines(30) } });
    await r.commit({
      message: 'chore(deps): bump vitest to v5',
      files: { 'pnpm-lock.yaml': lines(30), 'src/a.ts': lines(10), 'src/a.test.ts': lines(10) },
    });
    await r.commit({ message: 'style: reformat with prettier', files: { 'src/b.ts': lines(20), 'src/b.test.ts': lines(20) } });
    await r.commit({ message: 'feat: tiny tweak to the parser', files: { 'src/c.ts': 'c\n', 'src/c.test.ts': 'c\n' } });
    await r.commit({ message: 'feat: huge rewrite of the parser', files: { 'src/d.ts': lines(300), 'src/d.test.ts': lines(50) } });
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`src/m${i}.ts`, lines(2)]));
    await r.commit({ message: 'feat: spread change across modules', files: { ...many, 'src/m.test.ts': lines(2) } });
    await r.commit({ message: 'fix bug', files: { 'src/e.ts': lines(20), 'src/e.test.ts': lines(20) } });
    await r.commit({ message: 'build: regenerate api client', files: { 'generated/client.ts': lines(20), 'src/f.test.ts': lines(20) } });

    const result = await mine(r.path);
    expect(result.scanned).toBe(11);
    expect(reasons(find(result, 'chore: initial import'))).toContain('root-commit');
    expect(reasons(find(result, 'feat: add search without tests'))).toEqual(['no-tests']);
    expect(reasons(find(result, 'test: cover the search module'))).toEqual(['no-source']);
    expect(reasons(find(result, 'docs: explain the search feature'))).toEqual(['docs-only', 'no-tests', 'too-small', 'too-few-files']);
    expect(reasons(find(result, 'chore(deps): bump vitest to v5'))).toEqual(['dependency-update']);
    expect(reasons(find(result, 'style: reformat with prettier'))).toEqual(['formatting']);
    expect(reasons(find(result, 'feat: tiny tweak to the parser'))).toEqual(['too-small']);
    expect(reasons(find(result, 'feat: huge rewrite of the parser'))).toEqual(['too-large']);
    expect(reasons(find(result, 'feat: spread change across modules'))).toEqual(['too-many-files']);
    expect(reasons(find(result, 'fix bug'))).toEqual(['no-description']);
    expect(reasons(find(result, 'build: regenerate api client'))).toEqual(['generated-only', 'no-source']);
  });

  it('keeps only commits inside the include/exclude paths', async () => {
    const r = await setup();
    await r.commit({ message: 'feat: web search box', files: { 'web/search.ts': lines(20), 'web/search.test.ts': lines(10) } });
    await r.commit({ message: 'feat: server search api', files: { 'server/search.go': lines(20), 'server/search_test.go': lines(10) } });
    await r.commit({
      message: 'feat: search across web and server',
      files: { 'web/both.ts': lines(10), 'server/both.go': lines(10), 'web/both.test.ts': lines(10) },
    });
    await r.commit({ message: 'feat: legacy web widget', files: { 'web/legacy/w.ts': lines(20), 'web/legacy/w.test.ts': lines(10) } });
    const result = await mine(r.path, { scope: { include: ['web'], exclude: ['web/legacy/**'] } });
    expect(reasons(find(result, 'feat: web search box'))).toEqual([]);
    expect(find(result, 'feat: server search api').excluded).toEqual([
      { reason: 'out-of-scope', detail: 'server/search.go is outside the mine include/exclude paths' },
    ]);
    expect(reasons(find(result, 'feat: search across web and server'))).toEqual(['out-of-scope']);
    expect(reasons(find(result, 'feat: legacy web widget'))).toEqual(['out-of-scope']);
    // Without a scope everything is in.
    expect(reasons(find(await mine(r.path), 'feat: server search api'))).toEqual([]);
  });

  it('honours custom thresholds', async () => {
    const r = await setup();
    await r.commit({ message: 'feat: tiny tweak to the parser', files: { 'src/c.ts': 'c\n', 'src/c.test.ts': 'c\n' } });
    const result = await mine(r.path, { thresholds: { minLines: 1 } });
    expect(find(result, 'feat: tiny tweak to the parser').excluded).toEqual([]);
  });

  it('skips merge commits and respects the date range', async () => {
    const r = await setup();
    await r.git('checkout', '-q', '-b', 'side');
    await r.commit({ message: 'feat: side branch work on export', files: { 'src/x.ts': lines(20), 'src/x.test.ts': lines(20) } });
    await r.git('checkout', '-q', 'main');
    await r.commit({ message: 'feat: main branch work on import', files: { 'src/y.ts': lines(20), 'src/y.test.ts': lines(20) } });
    await r.git('merge', '-q', '--no-ff', '-m', 'Merge branch side', 'side');

    const all = await mine(r.path, { since: '1y' });
    expect(all.candidates.map((c) => c.subject).sort()).toEqual([
      'chore: initial import',
      'feat: main branch work on import',
      'feat: side branch work on export',
    ]);
    expect((await mine(r.path, { until: '2000-01-01' })).scanned).toBe(0);
  });

  it('converts short relative dates for git', () => {
    expect(toGitDate('6m')).toBe('6 months ago');
    expect(toGitDate('2w')).toBe('2 weeks ago');
    expect(toGitDate('2026-01-01')).toBe('2026-01-01');
  });
});
