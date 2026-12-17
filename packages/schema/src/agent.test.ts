import { describe, expect, it } from 'vitest';
import { validateAgentConfig, type AgentConfig } from './index.ts';

const hash = 'a'.repeat(64);

const config: AgentConfig = {
  id: 'cc-sonnet',
  adapter: 'claude-code',
  model: 'claude-sonnet-5-5',
  params: { effort: 'high', maxTurns: 30, verbose: false },
  files: [
    { kind: 'rules', path: 'CLAUDE.md', sha256: hash },
    { kind: 'skill', path: '.claude/skills/review/SKILL.md', sha256: hash },
  ],
};

describe('agent config', () => {
  it('accepts a full and a minimal config', () => {
    expect(validateAgentConfig(config).ok).toBe(true);
    expect(validateAgentConfig({ id: 'oc', adapter: 'opencode' }).ok).toBe(true);
  });

  it('rejects bad ids, params and file hashes', () => {
    const result = validateAgentConfig({
      ...config,
      id: 'has space',
      params: { nested: { no: true } },
      files: [{ kind: 'prompt', path: 'CLAUDE.md', sha256: 'ABC' }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((i) => i.path)).toEqual(['id', 'params.nested', 'files[0].kind', 'files[0].sha256']);
    }
  });

  it('rejects the same file listed twice', () => {
    const files = [config.files![0]!, config.files![0]!];
    const result = validateAgentConfig({ ...config, files });
    expect(result).toEqual({ ok: false, issues: [{ path: 'files[1].path', message: 'duplicate file "CLAUDE.md"' }] });
  });
});
