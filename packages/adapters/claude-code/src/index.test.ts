import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { claudeCodeAdapter, parseClaudeOutput } from './index.ts';

// Recorded from claude 2.1.351 (stream-json), scrubbed of ids and paths.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

const build = (config: Record<string, unknown> = {}) =>
  claudeCodeAdapter.buildInvocation({ prompt: 'fix the bug', cwd: '/repo', config: { id: 'c', adapter: 'claude-code', ...config } });

describe('claudeCodeAdapter.buildInvocation', () => {
  it('runs headless with streamed JSON and edits allowed by default', () => {
    expect(build()).toEqual({
      command: 'claude',
      args: ['-p', 'fix the bug', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits'],
      cwd: '/repo',
    });
  });

  it('passes model and params', () => {
    const inv = build({ model: 'claude-sonnet-5-5', params: { permissionMode: 'bypassPermissions', maxTurns: 40, allowedTools: 'Bash(npm test:*)' } });
    expect(inv.args.slice(5)).toEqual([
      '--permission-mode', 'bypassPermissions',
      '--model', 'claude-sonnet-5-5',
      '--max-turns', '40',
      '--allowedTools', 'Bash(npm test:*)',
    ]);
  });

  it('rejects unknown or mistyped params', () => {
    expect(() => build({ params: { effort: 'high' } })).toThrow(/unknown claude-code param\(s\): effort/);
    expect(() => build({ params: { maxTurns: '40' } })).toThrow(/"maxTurns" must be a number/);
  });
});

describe('parseClaudeOutput', () => {
  it('reads tokens, cost, turns and tool calls from a successful run', () => {
    expect(parseClaudeOutput(fixture('success.jsonl'))).toEqual({
      tokens: { input: 6, output: 195, cacheRead: 63405, cacheWrite: 14021 },
      costUsd: 0.0035363499999999997,
      turns: 3,
      toolCalls: 2,
    });
  });

  it('reports a run stopped by the turn limit as an error', () => {
    expect(parseClaudeOutput(fixture('max-turns.jsonl'))).toEqual({
      tokens: { input: 2, output: 84, cacheRead: 11959, cacheWrite: 11762 },
      costUsd: 0.0025141900000000003,
      turns: 2,
      toolCalls: 1,
      error: 'Reached maximum number of turns (1)',
    });
  });

  it('sums assistant messages when the run was killed before its result', () => {
    const lines = fixture('success.jsonl').trim().split('\n');
    const killed = lines.filter((l) => !l.includes('"type":"result"')).join('\n');
    expect(parseClaudeOutput(killed)).toEqual({
      tokens: { input: 6, output: 35, cacheRead: 63405, cacheWrite: 14021 },
      turns: 3,
      toolCalls: 2,
    });
  });

  it('accepts the single-object json format and ignores noise', () => {
    const json = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 2 } });
    expect(parseClaudeOutput(`warning: something\n${json}\n{broken`)).toEqual({ tokens: { input: 1, output: 2 }, costUsd: 0.01, turns: 1 });
    expect(parseClaudeOutput('Error: not logged in')).toBeUndefined();
  });
});

describe('claudeCodeAdapter.parseVersion', () => {
  it('extracts the version number', () => {
    expect(claudeCodeAdapter.parseVersion?.('2.1.351 (Claude Code)')).toBe('2.1.351');
    expect(claudeCodeAdapter.parseVersion?.('nothing')).toBeUndefined();
  });
});

describe('claudeCodeAdapter.sandbox', () => {
  it('takes the login into a sandbox but not the list of projects on this machine', () => {
    const files = claudeCodeAdapter.sandbox?.homeFiles ?? [];
    expect(files.find((f) => f.path === '.claude/.credentials.json')).toEqual({ path: '.claude/.credentials.json', writeBack: true });
    const state = files.find((f) => f.path === '.claude.json');
    expect(state?.keepKeys).toContain('oauthAccount');
    expect(state?.keepKeys).not.toContain('projects');
    expect(state?.keepKeys).not.toContain('githubRepoPaths');
    expect(files.some((f) => f.path.includes('projects') || f.path.includes('history'))).toBe(false);
    expect(claudeCodeAdapter.sandbox?.env).toContain('ANTHROPIC_*');
  });
});
