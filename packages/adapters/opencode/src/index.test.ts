import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isOpenCodeDoneLine, NO_WEB_SEARCH_CONFIG, openCodeAdapter, parseOpenCodeOutput } from './index.ts';

// Recorded from opencode v2.6.3 (`run --format json`), ids scrubbed.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

const build = (config: Record<string, unknown> = {}, prompt = 'fix the bug') =>
  openCodeAdapter.buildInvocation({ prompt, cwd: '/repo', config: { id: 'c', adapter: 'opencode', ...config } });

const BASE = ['run', '--format', 'json', '--standalone', '--archived'];

describe('openCodeAdapter.buildInvocation', () => {
  it('runs non-interactively with JSON events on a private server, without web search', () => {
    expect(build()).toEqual({
      command: 'opencode',
      args: [...BASE, '--', 'fix the bug'],
      cwd: '/repo',
      env: { OPENCODE_CONFIG_CONTENT: '{"permission":{"websearch":"deny"}}' },
    });
    expect(JSON.parse(NO_WEB_SEARCH_CONFIG)).toEqual({ permission: { websearch: 'deny' } });
  });

  it('keeps web search when asked to', () => {
    expect(build({ params: { webSearch: true } }).env).toBeUndefined();
    expect(build({ params: { webSearch: false } }).env).toEqual({ OPENCODE_CONFIG_CONTENT: NO_WEB_SEARCH_CONFIG });
  });

  it('passes model and params', () => {
    const inv = build({ model: 'provider/model#high', params: { agent: 'build', auto: true } });
    expect(inv.args).toEqual([...BASE, '--model', 'provider/model#high', '--agent', 'build', '--auto', '--', 'fix the bug']);
    expect(build({ params: { auto: false } }).args).toEqual([...BASE, '--', 'fix the bug']);
  });

  it('keeps a prompt that starts with a dash after the separator', () => {
    expect(build({}, '-v please').args.slice(-2)).toEqual(['--', '-v please']);
  });

  it('rejects unknown or mistyped params', () => {
    expect(() => build({ params: { effort: 'high' } })).toThrow(/unknown opencode param\(s\): effort/);
    expect(() => build({ params: { auto: 'yes' } })).toThrow(/"auto" must be a boolean/);
    expect(() => build({ params: { webSearch: 1 } })).toThrow(/"webSearch" must be a boolean/);
  });
});

describe('parseOpenCodeOutput', () => {
  it('sums tokens and cost over the steps of a successful run', () => {
    const summary = parseOpenCodeOutput(fixture('success.jsonl'));
    expect(summary).toEqual({
      tokens: { input: 9211, output: 90, cacheRead: 17984, cacheWrite: 0 },
      costUsd: expect.closeTo(0.000724012, 12),
      turns: 3,
      toolCalls: 2,
    });
  });

  it('reports a provider error', () => {
    expect(parseOpenCodeOutput(fixture('provider-error.jsonl'))).toEqual({
      turns: 0,
      toolCalls: 0,
      error: expect.stringMatching(/^provider\.invalid-request: The service ID does not exist/),
    });
  });

  it('keeps the totals of a run killed part-way', () => {
    const partial = fixture('success.jsonl').trim().split('\n').slice(0, 3).join('\n') + '\n{"type":"tool_u';
    expect(parseOpenCodeOutput(partial)).toEqual({
      tokens: { input: 9003, output: 22, cacheRead: 0, cacheWrite: 0 },
      costUsd: expect.closeTo(0.000636392, 12),
      turns: 1,
      toolCalls: 1,
    });
  });

  it('returns undefined for output without events', () => {
    expect(parseOpenCodeOutput('')).toBeUndefined();
    expect(parseOpenCodeOutput('Error: something went wrong\n')).toBeUndefined();
  });
});

describe('isOpenCodeDoneLine', () => {
  // Recorded from opencode v2.6.3 after the agent's final answer, ids scrubbed.
  const wait =
    '{"type":"background_wait","timestamp":1797763548029,"sessionID":"ses_x","jobs":[{"id":"sh_x","kind":"shell","title":"pnpm test"}]}';

  it('marks the wait for background jobs as the end of the run', () => {
    expect(openCodeAdapter.isDoneLine).toBe(isOpenCodeDoneLine);
    expect(isOpenCodeDoneLine(wait)).toBe(true);
    expect(isOpenCodeDoneLine(`  ${wait}\r`)).toBe(true);
  });

  it('keeps waiting while the agent waits on a subagent', () => {
    // Recorded from opencode v2.6.3 when the agent ended its turn waiting on a subagent, ids scrubbed.
    const subagent =
      '{"type":"background_wait","timestamp":1798133991819,"sessionID":"ses_x","jobs":[{"id":"ses_y","kind":"subagent","title":"Find template dialog and graph"}]}';
    expect(isOpenCodeDoneLine(subagent)).toBe(false);
    const mixed =
      '{"type":"background_wait","sessionID":"ses_x","jobs":[{"id":"sh_x","kind":"shell","title":"pnpm test"},{"id":"ses_y","kind":"subagent","title":"Explore"}]}';
    expect(isOpenCodeDoneLine(mixed)).toBe(false);
    expect(isOpenCodeDoneLine('{"type":"background_wait","jobs":[{"id":"x"}]}')).toBe(false);
    expect(isOpenCodeDoneLine('{"type":"background_wait","jobs":[null]}')).toBe(false);
  });

  it('treats a wait without a job list as the end, like older versions', () => {
    expect(isOpenCodeDoneLine('{"type":"background_wait","sessionID":"ses_x"}')).toBe(true);
  });

  it('ignores other events and text that merely mentions it', () => {
    for (const line of fixture('success.jsonl').split('\n')) expect(isOpenCodeDoneLine(line)).toBe(false);
    expect(isOpenCodeDoneLine('{"type":"text","part":{"text":"background_wait"}}')).toBe(false);
    expect(isOpenCodeDoneLine('{"type":"background_wait"')).toBe(false);
    expect(isOpenCodeDoneLine('background_wait')).toBe(false);
  });
});

describe('openCodeAdapter.parseVersion', () => {
  it('reads the version of a v2 install', () => {
    expect(openCodeAdapter.parseVersion?.('opencode v2.6.3\n')).toBe('2.6.3');
  });
});

describe('openCodeAdapter.sandbox', () => {
  it('takes provider logins into a sandbox but not past sessions', () => {
    const db = openCodeAdapter.sandbox?.homeFiles?.find((f) => f.path === '.local/share/opencode/opencode.db');
    expect(db?.keepTables).toContain('credential');
    for (const history of ['session_v2', 'session_message', 'session_part', 'project', 'worktree', 'event']) {
      expect(db?.keepTables).not.toContain(history);
    }
  });
});
