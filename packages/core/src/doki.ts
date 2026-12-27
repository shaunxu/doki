import { join, resolve } from 'node:path';
import { VERIFY_DIR, dokiDir } from './ledger/paths.ts';
import type { AgentAdapter } from '@doki/schema';
import { detectAgent, type AgentDetection } from './agents/detect.ts';
import { BUILTIN_SANDBOXES, checkSandboxes, type Sandbox, type SandboxStatus } from './sandbox/sandbox.ts';
import { headCommit, isGitRepo } from './git/git.ts';
import { mine, type MineOptions, type MineResult } from './mine/mine.ts';
import { verify, type VerifyOptions, type VerifyResult, type VerifyTarget } from './verify/verify.ts';
import type { Candidate } from './mine/mine.ts';
import type { Run } from '@doki/schema';
import { estimateRun, startRun, type StartRunOptions } from './runner/service.ts';
import type { RunEstimate } from './runner/estimate.ts';
import { judgeStoredRuns, type JudgedRun } from './judge/service.ts';
import { collectReport, regress, setBaseline, type BaselineOptions, type BaselineResult, type RegressOptions, type ReportOptions } from './analysis/service.ts';
import type { RegressReport } from './analysis/regress.ts';
import type { ReportData } from '@doki/schema';
import type { RunFilter } from './ledger/ledger.ts';
import type { Verdict } from '@doki/schema';
import { initProject, type InitOptions, type InitResult } from './config/init.ts';
import { loadProjectConfig, type LoadedProjectConfig } from './config/load.ts';
import { checkWorkDir, resolveWorkDir, type WorkDirCheck } from './util/workdir.ts';
import {
  addManualTask,
  createDraft,
  listSuites,
  reviewCurrentDraft,
  saveDraftAsSuite,
  storeVerified,
  type ManualTaskInput,
} from './suite/service.ts';

export interface DokiOptions {
  /** Path of the repository under evaluation. */
  repo: string;
  /** Agent hosts available to this instance. Surfaces decide which to pass in. */
  adapters?: readonly AgentAdapter[];
  /** Sandboxes to choose from. Default: the built-in ones. */
  sandboxes?: readonly Sandbox[];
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
  /** Which sandboxes can run here, and how to fix the ones that cannot. */
  checkSandboxes(): Promise<SandboxStatus[]>;
  /** Creates `.doki/` and `doki.config.ts` and updates `.gitignore`. Never overwrites existing files. */
  init(options?: InitOptions): Promise<InitResult>;
  /** The validated `doki.config` of the repository, or undefined if there is none. */
  projectConfig(): Promise<LoadedProjectConfig | undefined>;
  /** Where temporary checkouts go (`workDir` in doki.config, else the system temp directory), and whether it has room. */
  checkWorkDir(): Promise<WorkDirCheck>;
  /** Scans git history for commits that could become tasks. Never runs code or calls a model. */
  mine(options?: MineOptions): Promise<MineResult>;
  /**
   * Fail-to-pass check of each target in a throwaway worktree. Runs the configured test command; never calls a model.
   * Complete command output goes to `.doki/verify/<commit>/` unless `logDir` says otherwise; worktrees go to
   * `workDir` from doki.config unless the options say otherwise.
   */
  verify(targets: readonly VerifyTarget[], options: VerifyOptions): Promise<VerifyResult[]>;
  /** Stores the candidates that passed verification in `.doki/candidates.json` for drafting. */
  storeVerified(candidates: readonly Candidate[], results: readonly VerifyResult[]): Promise<number>;
  /** Picks a balanced set of verified candidates into `.doki/draft.json`. */
  draftSuite(options: Parameters<typeof createDraft>[1]): ReturnType<typeof createDraft>;
  /** Adds a hand-picked task to the draft. */
  addTask(input: ManualTaskInput): ReturnType<typeof addManualTask>;
  /** Validates the draft and checks prompts for leaks. */
  reviewDraft(): ReturnType<typeof reviewCurrentDraft>;
  /** Fixes the draft as a new (immutable) version of suite `name`. */
  saveSuite(name: string, options?: Parameters<typeof saveDraftAsSuite>[2]): ReturnType<typeof saveDraftAsSuite>;
  listSuites(): ReturnType<typeof listSuites>;
  /** Expected cost and time of `run` with the same options, from earlier runs of the same tasks. Starts nothing. */
  estimateRun(options: StartRunOptions): Promise<RunEstimate>;
  /** Runs a suite with one config, recording every run in the ledger. Emits progress through `onEvent`. */
  run(options: StartRunOptions): Promise<Run[]>;
  /** Re-judges stored runs and overwrites their verdicts. */
  judge(filter?: RunFilter): Promise<JudgedRun[]>;
  /** Fixes a config's current runs as the suite's baseline. */
  setBaseline(options: BaselineOptions): BaselineResult;
  /** Compares a config with the suite's baseline under the regress rules. */
  regress(options: RegressOptions): Promise<RegressReport>;
  /** Scorecards of every config on every suite version with runs, for reports. */
  reportData(options?: ReportOptions): ReportData;
}

/** The facade every surface uses. */
export function createDoki(options: DokiOptions): Doki {
  const repo = resolve(options.repo);
  const adapters = options.adapters ?? [];
  const sandboxes = options.sandboxes ?? BUILTIN_SANDBOXES;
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
    checkSandboxes: () => checkSandboxes(sandboxes),
    init: (options) => initProject(repo, options),
    projectConfig: () => loadProjectConfig(repo),
    async checkWorkDir() {
      return checkWorkDir(resolveWorkDir(repo, (await loadProjectConfig(repo))?.config.workDir));
    },
    mine(options) {
      return mine(repo, options);
    },
    async verify(targets, options) {
      const workDir = (await loadProjectConfig(repo))?.config.workDir;
      return verify(repo, targets, {
        logDir: join(dokiDir(repo), VERIFY_DIR),
        ...(workDir !== undefined ? { workDir: resolveWorkDir(repo, workDir) } : {}),
        ...options,
      });
    },
    storeVerified: (candidates, results) => storeVerified(repo, candidates, results),
    draftSuite: (options) => createDraft(repo, options),
    addTask: (input) => addManualTask(repo, input),
    reviewDraft: () => reviewCurrentDraft(repo),
    saveSuite: (name, options) => saveDraftAsSuite(repo, name, options),
    listSuites: () => listSuites(repo),
    estimateRun: (options) => estimateRun(repo, adapters, options),
    run: (options) => startRun(repo, adapters, options, sandboxes),
    judge: (filter) => judgeStoredRuns(repo, filter),
    setBaseline: (options) => setBaseline(repo, options),
    regress: (options) => regress(repo, options),
    reportData: (options) => collectReport(repo, options),
  };
}
