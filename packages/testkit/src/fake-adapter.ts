import type { AgentAdapter } from '@doki/schema';

/**
 * An adapter backed by the local `node` binary, so tests can exercise
 * detection and invocation without calling any real model.
 */
export function fakeAdapter(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    id: 'fake',
    displayName: 'Fake Agent',
    binary: 'node',
    buildInvocation: ({ prompt, cwd }) => ({
      command: 'node',
      args: ['-e', 'process.stdout.write(JSON.stringify({ prompt: process.argv[1] }))', prompt],
      cwd,
    }),
    ...overrides,
  };
}
