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

/** Project settings from `doki.config.ts` (or .mjs/.js/.json) at the repository root. All fields are optional. */
export interface ProjectConfig {
  /** Shell command that runs tests; `{files}` expands to the task's test files. */
  testCommand?: string;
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
}

const minutes = () => integer(1);

export const validateProjectConfig = validator<ProjectConfig>(
  object<ProjectConfig>({
    testCommand: optional(string({ nonEmpty: true })),
    testSupport: optional(array(string({ nonEmpty: true }))),
    setupCommand: optional(string({ nonEmpty: true })),
    buildCommand: optional(string({ nonEmpty: true })),
    regressionCommand: optional(string({ nonEmpty: true })),
    repeat: optional(integer(1)),
    timeouts: optional(object<ProjectTimeouts>({ agent: optional(minutes()), test: optional(minutes()), setup: optional(minutes()) })),
    regress: optional(
      object<RegressRules>({
        maxPassRateDrop: optional(number({ min: 0 })),
        maxCostRatio: optional(number({ min: 0 })),
        maxRegressedTasks: optional(integer(0)),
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
    const seen = new Set<string>();
    config.agents?.forEach((agent, i) => {
      if (seen.has(agent.id)) issues.push({ path: `agents[${i}].id`, message: `duplicate agent id "${agent.id}"` });
      seen.add(agent.id);
    });
  },
);
