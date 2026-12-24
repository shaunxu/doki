import { array, integer, number, object, optional, string, validator } from './validate.ts';
import { validateAgentConfig, type AgentConfig } from './agent.ts';

/** An agent config as written in `doki.config.ts`. Rules/skill files are not supported there yet. */
export type ProjectAgent = Omit<AgentConfig, 'files'>;

/** Time limits in minutes. */
export interface ProjectTimeouts {
  agent?: number;
  test?: number;
  setup?: number;
}

/** When `doki regress` judges a config acceptable compared with the baseline. */
export interface RegressRules {
  /** Largest allowed drop in pass rate, as a fraction: 0.05 means 5 percentage points. Default 0.05. */
  maxPassRateDrop?: number;
  /** Largest allowed average cost per run, relative to the baseline: 1.2 means 20% more. Default 1.2. */
  maxCostRatio?: number;
  /** Most tasks allowed to regress (mostly passing in the baseline, mostly failing now). Default 2. */
  maxRegressedTasks?: number;
}

/**
 * A test command for part of a monorepo. Test files under a directory matching `match` run with
 * `command` in that directory, `{files}` expanding to paths relative to it.
 */
export interface TestCommandRule {
  /** Directory glob, e.g. `packages/*` or `web`. `*` matches within a path segment, `**` across segments. */
  match: string;
  command: string;
}

/** Which commits `doki mine` keeps. Sizes count changed lines and files in source and tests. */
export interface MineRules {
  /** Oldest commit to consider: `6m`, `2w`, `30d`, `1y` or a git date. Default `6m`. */
  since?: string;
  minLines?: number;
  maxLines?: number;
  minFiles?: number;
  maxFiles?: number;
  /** Path globs: a commit is kept only if all its source and test files match one (a directory name matches what is under it). */
  include?: string[];
  /** Path globs: a commit touching a matching source or test file is left out. */
  exclude?: string[];
}

/** Project settings from `doki.config.ts` (or .mjs/.js/.json) at the repository root. All fields are optional. */
export interface ProjectConfig {
  /** Shell command that runs tests; `{files}` expands to the task's test files. */
  testCommand?: string;
  /**
   * Test commands per directory, for monorepos; the first rule whose `match` fits a test file wins.
   * Test files no rule matches use `testCommand`. A test command exiting with 125 means "cannot run here".
   */
  testCommands?: TestCommandRule[];
  /**
   * Extra globs for files the tests read (fixtures, snapshots, ...), on top of the built-in patterns.
   * They travel with the acceptance tests. `*` matches within a path segment, `**` across segments.
   */
  testSupport?: string[];
  /** Shell command run in each fresh checkout before tests or the agent, e.g. `pnpm install`. */
  setupCommand?: string;
  /** Shell command that builds the project; a run whose build fails is judged failed. */
  buildCommand?: string;
  /** Shell command that runs the project's existing tests; a run that breaks them is judged failed. */
  regressionCommand?: string;
  /** Attempts per task for `doki run`. */
  repeat?: number;
  timeouts?: ProjectTimeouts;
  /** Agent configs available to `doki run --config <id>`. */
  agents?: ProjectAgent[];
  regress?: RegressRules;
  mine?: MineRules;
  /**
   * Where doki creates its throwaway checkouts and private homes: an absolute path, or one relative to
   * the repository root, outside the repository. Default: the system temp directory. Point it at a disk
   * when the temp directory is small or memory-backed (tmpfs) and the project installs large dependencies.
   */
  workDir?: string;
  /** Sandbox for the agent: `auto` (the lightweight one for this platform), a sandbox name, or `none`. */
  sandbox?: string;
}

const minutes = () => integer(1);

export const validateProjectConfig = validator<ProjectConfig>(
  object<ProjectConfig>({
    testCommand: optional(string({ nonEmpty: true })),
    testCommands: optional(array(object<TestCommandRule>({ match: string({ nonEmpty: true }), command: string({ nonEmpty: true }) }))),
    testSupport: optional(array(string({ nonEmpty: true }))),
    setupCommand: optional(string({ nonEmpty: true })),
    buildCommand: optional(string({ nonEmpty: true })),
    regressionCommand: optional(string({ nonEmpty: true })),
    repeat: optional(integer(1)),
    sandbox: optional(string({ nonEmpty: true })),
    workDir: optional(string({ nonEmpty: true })),
    timeouts: optional(object<ProjectTimeouts>({ agent: optional(minutes()), test: optional(minutes()), setup: optional(minutes()) })),
    regress: optional(
      object<RegressRules>({
        maxPassRateDrop: optional(number({ min: 0 })),
        maxCostRatio: optional(number({ min: 0 })),
        maxRegressedTasks: optional(integer(0)),
      }),
    ),
    mine: optional(
      object<MineRules>({
        since: optional(string({ nonEmpty: true })),
        minLines: optional(integer(0)),
        maxLines: optional(integer(0)),
        minFiles: optional(integer(0)),
        maxFiles: optional(integer(0)),
        include: optional(array(string({ nonEmpty: true }))),
        exclude: optional(array(string({ nonEmpty: true }))),
      }),
    ),
    agents: optional(
      array((value, path, issues) => {
        if (typeof value === 'object' && value !== null && 'files' in value) {
          issues.push({ path: `${path}.files`, message: 'rules/skill files are not supported in doki.config yet' });
          return;
        }
        const result = validateAgentConfig(value);
        if (!result.ok) issues.push(...result.issues.map((i) => ({ ...i, path: i.path ? `${path}.${i.path}` : path })));
      }),
    ),
  }),
  (config, issues) => {
    const { minLines, maxLines, minFiles, maxFiles } = config.mine ?? {};
    if (minLines !== undefined && maxLines !== undefined && minLines > maxLines) {
      issues.push({ path: 'mine.minLines', message: `must not exceed mine.maxLines (${maxLines})` });
    }
    if (minFiles !== undefined && maxFiles !== undefined && minFiles > maxFiles) {
      issues.push({ path: 'mine.minFiles', message: `must not exceed mine.maxFiles (${maxFiles})` });
    }
    const seen = new Set<string>();
    config.agents?.forEach((agent, i) => {
      if (seen.has(agent.id)) issues.push({ path: `agents[${i}].id`, message: `duplicate agent id "${agent.id}"` });
      seen.add(agent.id);
    });
  },
);
