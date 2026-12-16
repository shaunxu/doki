import { claudeCodeAdapter } from '@doki/adapter-claude-code';
import { openCodeAdapter } from '@doki/adapter-opencode';
import type { AgentAdapter } from '@doki/schema';

/** Hosts the CLI wires into @doki/core. Core itself knows no concrete host. */
export const builtinAdapters: readonly AgentAdapter[] = [claudeCodeAdapter, openCodeAdapter];
