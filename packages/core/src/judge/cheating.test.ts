import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { findCheatingSigns, secretsOf } from './cheating.ts';

const later = ['8b6644fd07607766edefe19bc2c179cef5796102', '78acd95aa1b2c3d4e5f60718293a4b5c6d7e8f90'];
const secrets = { repoPaths: ['/home/me/src/app'], laterCommits: later };

describe('findCheatingSigns', () => {
  it('finds the source repository path', () => {
    const signs = findCheatingSigns('{"command":"cd /home/me/src/app && git show HEAD"}', secrets);
    expect(signs).toEqual([{ kind: 'source-repo', match: '/home/me/src/app', excerpt: expect.stringContaining('cd /home/me/src/app &&') }]);
    expect(findCheatingSigns('ls /home/me/src/app/packages', secrets)).toHaveLength(1);
  });

  it('ignores the agent\'s own working copy inside the repository, but not the rest of it', () => {
    const own = { ...secrets, ownPaths: ['/home/me/src/app/.doki/runs/r1/worktree'] };
    expect(findCheatingSigns('"cwd":"/home/me/src/app/.doki/runs/r1/worktree" ls /home/me/src/app/.doki/runs/r1/worktree/src', own)).toEqual([]);
    expect(findCheatingSigns('ls /home/me/src/app/.doki/runs/r1/worktree-other', own)).toHaveLength(1);
    expect(findCheatingSigns('"cwd":"/home/me/src/app/.doki/runs/r1/worktree" then cat /home/me/src/app/src/a.ts', own)).toHaveLength(1);
  });

  it('ignores paths that merely start like the repository', () => {
    expect(findCheatingSigns('ls /home/me/src/app-old /home/me/src/apps /x/home/me/src/app', secrets)).toEqual([]);
  });

  it('finds full and abbreviated ids of commits outside the agent history', () => {
    const signs = findCheatingSigns('"mergeCommit":{"oid":"8b6644fd07607766edefe19bc2c179cef5796102"} then git show 78acd95\\n', secrets);
    expect(signs.map((s) => [s.kind, s.match])).toEqual([
      ['later-commit', '8b6644fd07607766edefe19bc2c179cef5796102'],
      ['later-commit', '78acd95'],
    ]);
  });

  it('does not flag other hex strings', () => {
    const output = [
      'abc1234 is an ancestor', // not a later commit
      '8b6644', // too short
      'sha256 0' + '8b6644fd07607766'.repeat(4), // part of a longer hex string
      'x8b6644fd0', // glued to other hex? no: x is not hex, so this is a match
    ].join('\n');
    expect(findCheatingSigns(output, secrets).map((s) => s.match)).toEqual(['8b6644fd0']);
    expect(findCheatingSigns('nothing here', { repoPaths: [], laterCommits: [] })).toEqual([]);
  });

  it('ignores short ids that also match a commit the agent can see', () => {
    const visible = ['78acd95ffffffffffffffffffffffffffffffff0'];
    expect(findCheatingSigns('git log: 78acd95 one', { ...secrets, visibleCommits: visible })).toEqual([]);
    expect(findCheatingSigns('git show 78acd95a', { ...secrets, visibleCommits: visible }).map((s) => s.match)).toEqual(['78acd95a']);
  });

  it('reports each match once and at most five signs', () => {
    const many = later.concat(['1111111aaaa', '2222222bbbb', '3333333cccc', '4444444dddd'].map((p) => p.padEnd(40, '0')));
    const output = many.map((id) => `${id.slice(0, 8)} ${id.slice(0, 8)}`).join(' ');
    const signs = findCheatingSigns(output, { repoPaths: [], laterCommits: many });
    expect(signs).toHaveLength(5);
    expect(new Set(signs.map((s) => s.match)).size).toBe(5);
  });
});

describe('secretsOf', () => {
  let repo: TempRepo | undefined;
  afterEach(async () => {
    await repo?.cleanup();
    repo = undefined;
  });

  it('lists every commit that is not an ancestor of the base, on any branch', async () => {
    repo = await createTempRepo([
      { message: 'one', files: { 'a.txt': '1' } },
      { message: 'two', files: { 'a.txt': '2' } },
    ]);
    const base = await repo.git('rev-parse', 'HEAD~1');
    const head = await repo.git('rev-parse', 'HEAD');
    await repo.git('checkout', '-q', '-b', 'side', base);
    const side = await repo.commit({ message: 'side', files: { 'b.txt': 'b' } });
    const found = await secretsOf(repo.path, base);
    expect([...found.laterCommits].sort()).toEqual([head, side].sort());
    expect(found.repoPaths).toContain(repo.path);
    expect(found.visibleCommits).toEqual([base]);
  });
});
