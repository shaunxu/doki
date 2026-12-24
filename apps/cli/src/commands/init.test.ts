import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, fakeAdapter, type TempRepo } from '@doki/testkit';
import { run } from '../program.ts';

describe('doki init', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  async function doki(args: string[], installed = true) {
    const out: string[] = [];
    const adapter = fakeAdapter(installed ? {} : { binary: 'definitely-not-a-doki-host' });
    await run(['node', 'doki', ...args], { io: { out: (l) => out.push(l), err: () => {}, cwd: repo!.path }, adapters: [adapter] });
    return out.join('\n');
  }

  it('sets up a repository once and leaves it alone afterwards', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'a.txt': 'a' } }]);
    const first = await doki(['init']);
    expect(first).toContain('Created doki.config.mts with agents: fake');
    expect(first).toContain('Created .gitignore: .doki/runs/, .doki/baselines/, .doki/candidates.json, .doki/verify/, .doki/draft.json, .doki/report.html');
    expect(readFileSync(join(repo.path, 'doki.config.mts'), 'utf8')).toContain('{ id: "fake", adapter: "fake" },');

    const second = await doki(['init']);
    expect(second).toContain('Kept existing doki.config.mts');
    expect(second).toContain(".gitignore already ignores doki's local data");
  });

  it('points at per-package test commands in a workspace', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'package.json': '{"workspaces":["packages/*"]}' } }]);
    const out = await doki(['init']);
    expect(out).toContain("Found a npm workspace (packages/*): testCommands runs each package's test script in its directory.");
    expect(out).toContain('Next: check testCommands in doki.config.mts');
  });

  it('leaves the agents list empty when no host is installed', async () => {
    repo = await createTempRepo([{ message: 'init', files: { 'a.txt': 'a' } }]);
    const out = await doki(['init'], false);
    expect(out).toMatch(/Created doki.config.mts$/m);
    expect(readFileSync(join(repo.path, 'doki.config.mts'), 'utf8')).toContain('// { id: "my-agent"');
  });
});
