import { array, integer, object, optional, string, validator } from './validate.ts';
import { validateAgentConfig, type AgentConfig } from './agent.ts';

/** An agent config as written in `doki.config.ts`. Rules/skill files are not supported there yet. */
export type ProjectAgent = Omit<AgentConfig, 'files'>;

/** Time limits in minutes. */
export interface ProjectTimeouts {
  agent?: number;
  test?: number;
  setup?: number;
}

/** Project settings from `doki.config.ts` (or .mjs/.js/.json) at the repository root. All fields are optional. */
export interface ProjectConfig {
  /** Shell command that runs tests; `{files}` expands to the task's test files. */
  testCommand?: string;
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
}

const minutes = () => integer(1);

export const validateProjectConfig = validator<ProjectConfig>(
  object<ProjectConfig>({
    testCommand: optional(string({ nonEmpty: true })),
    setupCommand: optional(string({ nonEmpty: true })),
    buildCommand: optional(string({ nonEmpty: true })),
    regressionCommand: optional(string({ nonEmpty: true })),
    repeat: optional(integer(1)),
    timeouts: optional(object<ProjectTimeouts>({ agent: optional(minutes()), test: optional(minutes()), setup: optional(minutes()) })),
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
