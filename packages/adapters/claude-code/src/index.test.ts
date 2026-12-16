import { describe, expect, it } from 'vitest';
import { claudeCodeAdapter } from './index.ts';

describe('claudeCodeAdapter', () => {
  it('builds a headless invocation with JSON output', () => {
    const inv = claudeCodeAdapter.buildInvocation({
      prompt: 'fix the bug',
      cwd: '/repo',
      config: { id: 'default', adapter: 'claude-code' },
    });
    expect(inv).toEqual({ command: 'claude', args: ['-p', 'fix the bug', '--output-format', 'json'], cwd: '/repo' });
  });

  it('passes the model when configured', () => {
    const inv = claudeCodeAdapter.buildInvocation({
      prompt: 'p',
      cwd: '/repo',
      config: { id: 'c', adapter: 'claude-code', model: 'some-model' },
    });
    expect(inv.args.slice(-2)).toEqual(['--model', 'some-model']);
  });
});
