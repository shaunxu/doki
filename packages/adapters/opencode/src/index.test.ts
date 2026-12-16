import { describe, expect, it } from 'vitest';
import { openCodeAdapter } from './index.ts';

describe('openCodeAdapter', () => {
  it('builds a run invocation', () => {
    const inv = openCodeAdapter.buildInvocation({
      prompt: 'fix the bug',
      cwd: '/repo',
      config: { id: 'default', adapter: 'opencode', model: 'provider/model' },
    });
    expect(inv).toEqual({ command: 'opencode', args: ['run', 'fix the bug', '--model', 'provider/model'], cwd: '/repo' });
  });
});
