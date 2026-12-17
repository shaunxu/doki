import { resolve } from 'node:path';
import type { AgentAdapter } from '@doki/schema';
import { detectAgent, type AgentDetection } from './agents/detect.ts';
import { headCommit, isGitRepo } from './git/git.ts';
import { mine, type MineOptions, type MineResult } from './mine/mine.ts';
import { verify, type VerifyOptions, type VerifyResult, type VerifyTarget } from './verify/verify.ts';

export interface DokiOptions {
  /** Path of the repository under evaluation. */
  repo: string;
  /** Agent hosts available to this instance. Surfaces decide which to pass in. */
  adapters?: readonly AgentAdapter[];
}

export interface RepoInfo {
  path: string;
  isGitRepo: boolean;
  head?: string;
}

export interface Doki {
  readonly repo: string;
  readonly adapters: readonly AgentAdapter[];
  repoInfo(): Promise<RepoInfo>;
  detectAgents(): Promise<AgentDetection[]>;
  /** Scans git history for commits that could become tasks. Never runs code or calls a model. */
  mine(options?: MineOptions): Promise<MineResult>;
  /** Fail-to-pass check of each target in a throwaway worktree. Runs the configured test command; never calls a model. */
  verify(targets: readonly VerifyTarget[], options: VerifyOptions): Promise<VerifyResult[]>;
}

/** The facade every surface uses. */
export function createDoki(options: DokiOptions): Doki {
  const repo = resolve(options.repo);
  const adapters = options.adapters ?? [];
  return {
    repo,
    adapters,
    async repoInfo() {
      const inRepo = await isGitRepo(repo);
      const head = inRepo ? await headCommit(repo) : undefined;
      return { path: repo, isGitRepo: inRepo, ...(head ? { head } : {}) };
    },
    detectAgents() {
      return Promise.all(adapters.map((adapter) => detectAgent(adapter)));
    },
    mine(options) {
      return mine(repo, options);
    },
    verify(targets, options) {
      return verify(repo, targets, options);
    },
  };
}
