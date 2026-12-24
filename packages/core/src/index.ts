// @doki/core — the engine. Every surface (cli, tui, server, mcp) calls into this.
// Rules: no console output, no prompts, no UI; return data and emit events.

export { CORE_VERSION } from './version.ts';
export { createDoki } from './doki.ts';
export type { Doki, DokiOptions, RepoInfo } from './doki.ts';
export { detectAgent } from './agents/detect.ts';
export type { AgentDetection } from './agents/detect.ts';
export { git, headCommit, isGitRepo } from './git/git.ts';
export * from './ledger/index.ts';
export * from './mine/index.ts';
export * from './verify/index.ts';
export * from './suite/index.ts';
export * from './runner/index.ts';
export * from './events/index.ts';
export * from './config/index.ts';
export * from './judge/index.ts';
export * from './analysis/index.ts';
export * from './sandbox/index.ts';
export { createWorktree, withWorktree } from './git/worktree.ts';
export { copyFilesFromCommit, createIsolatedCheckout } from './git/isolated.ts';
export type { IsolatedCheckout } from './git/isolated.ts';
export type { Worktree } from './git/worktree.ts';
export { fillTestCommand, runCommand, runShell, shellQuote } from './util/process.ts';
export type { ShellOptions, ShellResult } from './util/process.ts';
export { LOW_SPACE_BYTES, checkWorkDir, makeTempDir, resolveWorkDir, workDirWarnings } from './util/workdir.ts';
export type { WorkDirCheck, WorkDirStats } from './util/workdir.ts';
export { canonicalJson, hashConfig, sha256Hex } from './util/hash.ts';
