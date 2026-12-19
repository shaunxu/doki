import type { AgentAdapter, AgentOutputSummary, ConfigParamValue, SandboxNeeds, TokenUsage } from '@doki/schema';

/**
 * Params understood by this adapter (`params` of an agent config):
 * - `permissionMode`: Claude Code permission mode, default `acceptEdits` (file edits allowed, shell commands
 *   not pre-approved). `bypassPermissions` lets the agent run any command on this machine.
 * - `maxTurns`: stop after this many turns.
 * - `allowedTools`: tools allowed without asking, e.g. `"Bash(npm test:*) Edit"`.
 */
export const CLAUDE_CODE_PARAMS = ['permissionMode', 'maxTurns', 'allowedTools'] as const;
export const DEFAULT_PERMISSION_MODE = 'acceptEdits';

function param(params: Record<string, ConfigParamValue>, key: string, kind: 'string' | 'number'): string | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== kind) throw new Error(`claude-code param "${key}" must be a ${kind}, got ${JSON.stringify(value)}`);
  return String(value);
}

interface StreamUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface StreamEvent {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  num_turns?: number;
  total_cost_usd?: number;
  usage?: StreamUsage;
  errors?: unknown;
  result?: unknown;
  message?: { id?: string; content?: { type?: string }[]; usage?: StreamUsage };
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

function tokensOf(usage: StreamUsage | undefined): TokenUsage | undefined {
  if (!usage || !isCount(usage.input_tokens) || !isCount(usage.output_tokens)) return undefined;
  return {
    input: usage.input_tokens,
    output: usage.output_tokens,
    ...(isCount(usage.cache_read_input_tokens) ? { cacheRead: usage.cache_read_input_tokens } : {}),
    ...(isCount(usage.cache_creation_input_tokens) ? { cacheWrite: usage.cache_creation_input_tokens } : {}),
  };
}

function errorOf(result: StreamEvent): string {
  if (Array.isArray(result.errors) && result.errors.length > 0) return result.errors.map(String).join('; ');
  if (typeof result.result === 'string' && result.result.trim()) return result.result.trim().slice(0, 500);
  return result.subtype ?? 'error';
}

/**
 * Reads `--output-format stream-json --verbose` output (one JSON event per line); a single `--output-format json`
 * result object works too. Without a final result event (the run was killed), tokens and turns are summed
 * from the assistant messages seen so far and the cost is unknown.
 */
export function parseClaudeOutput(output: string): AgentOutputSummary | undefined {
  let result: StreamEvent | undefined;
  let toolCalls = 0;
  let sawAssistant = false;
  // Usage per assistant message id; a message can be streamed as several events sharing one id.
  const messages = new Map<string, StreamUsage | undefined>();
  for (const line of output.split('\n')) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    let event: StreamEvent;
    try {
      event = JSON.parse(text) as StreamEvent;
    } catch {
      continue;
    }
    if (event.type === 'result') result = event;
    else if (event.type === 'assistant' && event.message) {
      sawAssistant = true;
      toolCalls += event.message.content?.filter((c) => c.type === 'tool_use').length ?? 0;
      messages.set(event.message.id ?? `#${messages.size}`, event.message.usage);
    }
  }
  if (!result && !sawAssistant) return undefined;

  const summary: AgentOutputSummary = {};
  if (sawAssistant) summary.toolCalls = toolCalls;
  if (result) {
    const tokens = tokensOf(result.usage);
    if (tokens) summary.tokens = tokens;
    if (typeof result.total_cost_usd === 'number' && result.total_cost_usd >= 0) summary.costUsd = result.total_cost_usd;
    if (isCount(result.num_turns)) summary.turns = result.num_turns;
    if (result.is_error === true) summary.error = errorOf(result);
  } else {
    const total: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const usage of messages.values()) {
      const t = tokensOf(usage);
      if (!t) continue;
      total.input += t.input;
      total.output += t.output;
      total.cacheRead! += t.cacheRead ?? 0;
      total.cacheWrite! += t.cacheWrite ?? 0;
    }
    summary.tokens = total;
    summary.turns = messages.size;
  }
  return summary;
}

/**
 * What Claude Code needs in a sandbox: its login and the parts of its settings that choose the model or
 * provider. `~/.claude.json` also lists every project on this machine by path, so only login fields are kept.
 */
export const CLAUDE_CODE_SANDBOX: SandboxNeeds = {
  homeFiles: [
    { path: '.claude/.credentials.json', writeBack: true },
    {
      path: '.claude.json',
      keepKeys: ['oauthAccount', 'userID', 'hasCompletedOnboarding', 'lastOnboardingVersion', 'firstStartTime', 'installMethod', 'primaryApiKey', 'customApiKeyResponses'],
    },
    { path: '.claude/settings.json', keepKeys: ['env', 'model'] },
  ],
  env: ['ANTHROPIC_*', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'],
};

/** Drives Claude Code in headless (print) mode with streamed JSON output, so partial runs still yield metrics. */
export const claudeCodeAdapter: AgentAdapter = {
  id: 'claude-code',
  displayName: 'Claude Code',
  binary: 'claude',
  buildInvocation({ prompt, cwd, config }) {
    const params = config.params ?? {};
    const unknown = Object.keys(params).filter((k) => !(CLAUDE_CODE_PARAMS as readonly string[]).includes(k));
    if (unknown.length > 0) {
      throw new Error(`unknown claude-code param(s): ${unknown.join(', ')}; supported: ${CLAUDE_CODE_PARAMS.join(', ')}`);
    }
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
    args.push('--permission-mode', param(params, 'permissionMode', 'string') ?? DEFAULT_PERMISSION_MODE);
    if (config.model) args.push('--model', config.model);
    const maxTurns = param(params, 'maxTurns', 'number');
    if (maxTurns !== undefined) args.push('--max-turns', maxTurns);
    const allowedTools = param(params, 'allowedTools', 'string');
    if (allowedTools !== undefined) args.push('--allowedTools', allowedTools);
    return { command: 'claude', args, cwd };
  },
  parseOutput: parseClaudeOutput,
  sandbox: CLAUDE_CODE_SANDBOX,
  parseVersion: (output) => /\d+\.\d+\.\d+(?:[-+][\w.]+)?/.exec(output)?.[0],
};
