import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentAdapter } from '@doki/schema';

const execFileAsync = promisify(execFile);

export interface AgentDetection {
  id: string;
  displayName: string;
  installed: boolean;
  version?: string;
}

/** Checks whether an adapter's binary is installed by running `<binary> --version`. */
export async function detectAgent(adapter: AgentAdapter, timeoutMs = 10_000): Promise<AgentDetection> {
  const base = { id: adapter.id, displayName: adapter.displayName };
  try {
    const { stdout } = await execFileAsync(adapter.binary, ['--version'], { timeout: timeoutMs });
    const raw = stdout.trim().split('\n')[0] ?? '';
    const version = adapter.parseVersion?.(raw) ?? raw;
    return { ...base, installed: true, ...(version ? { version } : {}) };
  } catch {
    return { ...base, installed: false };
  }
}
