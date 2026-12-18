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
