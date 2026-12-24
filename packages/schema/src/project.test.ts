import { describe, expect, it } from 'vitest';
import { validateProjectConfig, type ProjectConfig } from './index.ts';

const full: ProjectConfig = {
  testCommand: 'pnpm vitest run {files}',
  setupCommand: 'pnpm install --frozen-lockfile',
  testSupport: ['golden/**'],
  repeat: 3,
  timeouts: { agent: 30, test: 10, setup: 15 },
  agents: [
    { id: 'cc-sonnet', adapter: 'claude-code', model: 'claude-sonnet-5-5', params: { effort: 'high' } },
    { id: 'oc', adapter: 'opencode' },
  ],
};

describe('project config', () => {
  it('accepts a full and an empty config', () => {
    expect(validateProjectConfig(full).ok).toBe(true);
    expect(validateProjectConfig({}).ok).toBe(true);
  });

  it('accepts a sandbox name', () => {
    expect(validateProjectConfig({ sandbox: 'auto' }).ok).toBe(true);
    expect(validateProjectConfig({ sandbox: 'bwrap' }).ok).toBe(true);
    const empty = validateProjectConfig({ sandbox: '' });
    expect(empty.ok).toBe(false);
  });

  it('accepts mine rules and rejects inverted ranges', () => {
    expect(validateProjectConfig({ mine: { since: '1y', minLines: 5, maxLines: 600, minFiles: 1, maxFiles: 12 } }).ok).toBe(true);
    const result = validateProjectConfig({ mine: { since: '', minLines: 50, maxLines: 10, minFiles: 3, maxFiles: 2, maxLines2: 1 } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((i) => i.path)).toEqual(['mine.since', 'mine.maxLines2']);
    }
    const inverted = validateProjectConfig({ mine: { minLines: 50, maxLines: 10, minFiles: 3, maxFiles: 2 } });
    expect(inverted.ok).toBe(false);
    if (!inverted.ok) expect(inverted.issues.map((i) => i.path)).toEqual(['mine.minLines', 'mine.minFiles']);
  });

  it('accepts per-directory test commands and mine paths', () => {
    const config = {
      testCommands: [{ match: 'packages/*', command: 'pnpm test {files}' }],
      mine: { include: ['packages/**'], exclude: ['packages/server'] },
    };
    expect(validateProjectConfig(config).ok).toBe(true);
    const bad = validateProjectConfig({ testCommands: [{ match: '', command: 'x' }, { command: 'x' }], mine: { include: [''] } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((i) => i.path)).toEqual(['testCommands[0].match', 'testCommands[1].match', 'mine.include[0]']);
  });

  it('accepts a work directory', () => {
    expect(validateProjectConfig({ workDir: '../doki-work' }).ok).toBe(true);
    expect(validateProjectConfig({ workDir: '' }).ok).toBe(false);
  });

  it('rejects empty test-support globs', () => {
    const result = validateProjectConfig({ testSupport: ['ok/**', ''] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['testSupport[1]']);
  });

  it('points at the offending fields', () => {
    const result = validateProjectConfig({
      testCommand: '',
      repeat: 0,
      timeouts: { agent: 1.5, tests: 3 },
      agents: [{ id: 'bad id', adapter: 'claude-code' }, { adapter: 'opencode' }],
      extra: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((i) => i.path)).toEqual([
        'testCommand',
        'repeat',
        'timeouts.agent',
        'timeouts.tests',
        'agents[0].id',
        'agents[1].id',
        'extra',
      ]);
    }
  });

  it('rejects duplicate agent ids and rules files', () => {
    const dup = validateProjectConfig({ agents: [{ id: 'a', adapter: 'x' }, { id: 'a', adapter: 'y' }] });
    expect(dup).toEqual({ ok: false, issues: [{ path: 'agents[1].id', message: 'duplicate agent id "a"' }] });
    const files = validateProjectConfig({ agents: [{ id: 'a', adapter: 'x', files: [] }] });
    expect(files.ok).toBe(false);
    if (!files.ok) expect(files.issues[0]?.path).toBe('agents[0].files');
  });
});
