import type { AgentAdapter } from '@doki/schema';

/** Drives OpenCode through its non-interactive `run` command. */
export const openCodeAdapter: AgentAdapter = {
  id: 'opencode',
  displayName: 'OpenCode',
  binary: 'opencode',
  buildInvocation({ prompt, cwd, config }) {
    const args = ['run', prompt];
    if (config.model) args.push('--model', config.model);
    return { command: 'opencode', args, cwd };
  },
};
