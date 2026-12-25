import type { AgentAdapter, AgentOutputSummary, ConfigParamValue, SandboxNeeds, TokenUsage } from '@doki/schema';

/**
 * Params understood by this adapter (`params` of an agent config):
 * - `agent`: OpenCode agent to use (`--agent`), e.g. `"build"`.
 * - `auto`: auto-approve permissions that are not explicitly denied (`--auto`). OpenCode allows every tool by
 *   default, so this only matters when the user's OpenCode config sets some permissions to "ask".
 *
 * - `webSearch`: keep OpenCode's `websearch` tool (default `false`). It needs a web search integration set up
 *   in OpenCode; without one, a non-interactive run cancels the setup request and exits with an error, cutting
 *   the agent off. Disabled, the agent can still fetch pages it knows with `webfetch`.
 *
 * Model variants go in the model itself: `provider/model#variant`.
 */
export const OPENCODE_PARAMS = ['agent', 'auto', 'webSearch'] as const;

/**
 * Config layered on top of the user's own OpenCode config for every run (OpenCode reads it from this variable).
 * Disables web search, which cannot be set up without someone at the keyboard.
 */
export const NO_WEB_SEARCH_CONFIG = JSON.stringify({ permission: { websearch: 'deny' } });

function param(params: Record<string, ConfigParamValue>, key: string, kind: 'string' | 'boolean'): ConfigParamValue | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== kind) throw new Error(`opencode param "${key}" must be a ${kind}, got ${JSON.stringify(value)}`);
  return value;
}

interface StepTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

interface RunEvent {
  type?: string;
  jobs?: unknown;
  part?: { type?: string; cost?: number; tokens?: StepTokens };
  error?: { type?: string; message?: string };
}

const count = (n: unknown): number => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0);

function errorOf(event: RunEvent): string {
  const { type, message } = event.error ?? {};
  const text = typeof message === 'string' && message.trim() ? message.trim().slice(0, 500) : undefined;
  if (text && typeof type === 'string') return `${type}: ${text}`;
  return text ?? (typeof type === 'string' ? type : 'error');
}

/**
 * Reads `opencode run --format json` output: one JSON event per line. Every finished step (one model round trip)
 * reports its own tokens and cost, so a run that was killed part-way still yields the totals so far.
 * Reasoning tokens are counted as output.
 */
export function parseOpenCodeOutput(output: string): AgentOutputSummary | undefined {
  const tokens: Required<TokenUsage> = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let cost = 0;
  let costKnown = false;
  let turns = 0;
  let toolCalls = 0;
  let sawEvent = false;
  const errors: string[] = [];
  for (const line of output.split('\n')) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    let event: RunEvent;
    try {
      event = JSON.parse(text) as RunEvent;
    } catch {
      continue;
    }
    if (typeof event.type !== 'string') continue;
    sawEvent = true;
    if (event.type === 'tool_use') toolCalls++;
    else if (event.type === 'error') errors.push(errorOf(event));
    else if (event.type === 'step_finish' && event.part) {
      turns++;
      const t = event.part.tokens ?? {};
      tokens.input += count(t.input);
      tokens.output += count(t.output) + count(t.reasoning);
      tokens.cacheRead += count(t.cache?.read);
      tokens.cacheWrite += count(t.cache?.write);
      if (typeof event.part.cost === 'number' && event.part.cost >= 0) {
        cost += event.part.cost;
        costKnown = true;
      }
    }
  }
  if (!sawEvent) return undefined;
  const summary: AgentOutputSummary = { turns, toolCalls };
  if (turns > 0) summary.tokens = tokens;
  if (costKnown) summary.costUsd = cost;
  if (errors.length > 0) summary.error = errors.join('; ');
  return summary;
}

/** True when every job a `background_wait` event lists is a shell job; also for older events without a job list. */
function onlyShellJobs(jobs: unknown): boolean {
  if (!Array.isArray(jobs)) return true;
  return jobs.every((job) => typeof job === 'object' && job !== null && (job as { kind?: unknown }).kind === 'shell');
}

/**
 * OpenCode prints `background_wait` when the agent's turn ends while background jobs still run, and waits for them
 * before exiting. Shell jobs left behind after the final answer are leftovers: nothing reads their output any
 * more, so the run is done at that point. A subagent (or any other kind of job) is still working for the agent,
 * which goes on once it reports back: that wait is not the end of the run.
 */
export function isOpenCodeDoneLine(line: string): boolean {
  const text = line.trim();
  if (!text.startsWith('{') || !text.includes('background_wait')) return false;
  try {
    const event = JSON.parse(text) as RunEvent;
    return event.type === 'background_wait' && onlyShellJobs(event.jobs);
  } catch {
    return false;
  }
}

/**
 * What OpenCode needs in a sandbox. OpenCode v2 keeps provider logins in its database next to every past
 * session, so the copy keeps the login and catalog tables and empties the rest (sessions, projects, history).
 */
export const OPENCODE_SANDBOX: SandboxNeeds = {
  homeFiles: [
    {
      path: '.local/share/opencode/opencode.db',
      keepTables: ['credential', 'account', 'account_state', 'control_account', 'env_secret', 'kv', 'machine', 'space', 'migration'],
    },
    { path: '.local/share/opencode/auth.json' },
    { path: '.config/opencode/opencode.json' },
    { path: '.config/opencode/opencode.jsonc' },
  ],
  env: ['OPENCODE_*', '*_API_KEY'],
};

/**
 * Drives OpenCode (v2) through `opencode run` with JSON events. `--standalone` runs a private server per run
 * instead of the shared background service, so parallel runs in different worktrees stay apart, and
 * `--archived` keeps Doki's sessions out of the user's session list.
 */
export const openCodeAdapter: AgentAdapter = {
  id: 'opencode',
  displayName: 'OpenCode',
  binary: 'opencode',
  buildInvocation({ prompt, cwd, config }) {
    const params = config.params ?? {};
    const unknown = Object.keys(params).filter((k) => !(OPENCODE_PARAMS as readonly string[]).includes(k));
    if (unknown.length > 0) {
      throw new Error(`unknown opencode param(s): ${unknown.join(', ')}; supported: ${OPENCODE_PARAMS.join(', ')}`);
    }
    const args = ['run', '--format', 'json', '--standalone', '--archived'];
    if (config.model) args.push('--model', config.model);
    const agent = param(params, 'agent', 'string');
    if (agent !== undefined) args.push('--agent', String(agent));
    if (param(params, 'auto', 'boolean') === true) args.push('--auto');
    // `--` so a prompt starting with "-" is never read as a flag.
    args.push('--', prompt);
    if (param(params, 'webSearch', 'boolean') === true) return { command: 'opencode', args, cwd };
    return { command: 'opencode', args, cwd, env: { OPENCODE_CONFIG_CONTENT: NO_WEB_SEARCH_CONFIG } };
  },
  parseOutput: parseOpenCodeOutput,
  isDoneLine: isOpenCodeDoneLine,
  sandbox: OPENCODE_SANDBOX,
  parseVersion: (output) => /\d+\.\d+\.\d+(?:[-+][\w.]+)?/.exec(output)?.[0],
};
