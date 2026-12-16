import type { AgentAdapter } from '@doki/schema';

/** Drives Claude Code in headless (print) mode. */
export const claudeCodeAdapter: AgentAdapter = {
  id: 'claude-code',
  displayName: 'Claude Code',
  binary: 'claude',
  buildInvocation({ prompt, cwd, config }) {
    const args = ['-p', prompt, '--output-format', 'json'];
    if (config.model) args.push('--model', config.model);
    return { command: 'claude', args, cwd };
  },
};
