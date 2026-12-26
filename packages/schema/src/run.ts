import { anyOf, array, boolean, integer, isoDate, number, object, oneOf, optional, sha256, string, validator, type Check } from './validate.ts';

const nullValue: Check = (value, path, issues) => {
  if (value !== null) issues.push({ path, message: 'expected null' });
};

/** How the agent process ended. Says nothing about whether the tests pass; that is the Verdict's job. */
export const RUN_STATUSES = ['completed', 'failed', 'timeout', 'error'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** Files kept for the run, relative to its directory under `.doki/runs/`. */
export interface RunArtifacts {
  diff: string;
  trace?: string;
  testLog?: string;
  buildLog?: string;
  regressionLog?: string;
  /** Output of the reference check for this run's task. */
  referenceLog?: string;
}

/** Test cases counted from a test runner's summary. Skipped tests are left out: total = passed + failed. */
export interface TestCounts {
  passed: number;
  failed: number;
  total: number;
}

/** Outcome of a shell command run after the agent finished (tests, build). Raw facts; the Verdict interprets them. */
export interface AcceptanceResult {
  /** null when the tests were killed (timeout or abort). */
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** Acceptance tests only: test cases counted from the output, when its format is recognised. */
  cases?: TestCounts;
}

/** The same command outcome for the build and the existing-test checks. */
export type CheckResult = AcceptanceResult;

/**
 * Whether the reference solution passes the same checks in this environment, checked once per task before
 * the agent runs. A failing reference means an environment problem: the task is not scored.
 */
export interface ReferenceCheck {
  acceptance: boolean;
  /** Test cases the acceptance tests count on the reference solution, when the output format is recognised. */
  acceptanceCases?: number;
  /** Absent when no build command is configured. */
  build?: boolean;
  /** Absent when no regression command is configured. */
  regression?: boolean;
}

/**
 * Signs that the agent reached for the answer outside its checkout:
 * - `source-repo`: its output names the path of the repository doki runs in
 * - `later-commit`: its output names a commit it cannot see in its own history (e.g. the reference solution)
 */
export const CHEATING_SIGNS = ['source-repo', 'later-commit'] as const;
export type CheatingSignKind = (typeof CHEATING_SIGNS)[number];

export interface CheatingSign {
  kind: CheatingSignKind;
  /** The path or commit id found. */
  match: string;
  /** The output around it, for a person to check. */
  excerpt: string;
}

/** Versions in effect when the run happened, so results stay comparable months later. */
export interface RunEnvironment {
  doki: string;
  hostVersion?: string;
  node: string;
  /** e.g. "linux-x64". */
  platform: string;
  /** The sandbox the agent ran in, e.g. "bwrap", or "none". Absent on runs recorded before sandboxes existed. */
  sandbox?: string;
}

/**
 * Names a round: letters, digits, ".", "_" and "-", starting with a letter or digit. ".." is reserved for
 * time ranges, so a round name can never be mistaken for one.
 */
export const ROUND_PATTERN = /^(?!.*\.\.)[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;

/** The Nth attempt of one Task under one Config. */
export interface Run {
  id: string;
  taskId: string;
  suite: { name: string; version: number };
  configId: string;
  /** SHA-256 of the full config (incl. file hashes), so edits to a config under the same id are visible. */
  configHash: string;
  /** 1-based attempt number within this task × config, counted from 1 again by every `doki run`. */
  attempt: number;
  /**
   * The evaluation round the run belongs to, when one was named. Several `doki run` calls can share a round
   * (one per config, or a later one finishing an interrupted round).
   */
  round?: string;
  status: RunStatus;
  exitCode?: number;
  startedAt: string;
  /** Whole run: checkout, setup, agent and checks. */
  durationMs: number;
  /** The agent process alone; absent when it never started. */
  agentDurationMs?: number;
  /**
   * The agent had finished, but its host kept waiting (e.g. for background jobs) and doki stopped it.
   * `agentDurationMs` then ends when the agent finished.
   */
  stoppedWaiting?: boolean;
  /** Fields below are reported by the host and may be missing for some adapters. */
  tokens?: TokenUsage;
  costUsd?: number;
  turns?: number;
  toolCalls?: number;
  /** Absent when the run stopped before the tests could run. */
  acceptance?: AcceptanceResult;
  /** The build command, when configured. */
  build?: CheckResult;
  /** The project's existing tests (regression command), when configured. */
  regression?: CheckResult;
  /** How the reference solution fared in this environment; absent when the check was skipped. */
  reference?: ReferenceCheck;
  /** What went wrong: why the run errored, or the failure the host reported. */
  error?: string;
  /** Signs of cheating found in the agent's output; empty when none, absent when not checked. */
  cheating?: CheatingSign[];
  artifacts: RunArtifacts;
  env: RunEnvironment;
}

const count = () => integer(0);
const testCounts: Check = (value, path, issues) => {
  object<TestCounts>({ passed: count(), failed: count(), total: count() })(value, path, issues);
  const c = value as TestCounts;
  if (typeof c === 'object' && c !== null && c.total !== c.passed + c.failed) {
    issues.push({ path: path + '.total', message: 'must equal passed + failed' });
  }
};
const commandResult = () =>
  object<AcceptanceResult>({
    exitCode: anyOf(integer(), nullValue),
    timedOut: boolean(),
    durationMs: number({ min: 0 }),
    cases: optional(testCounts),
  });

export const validateRun = validator<Run>(
  object<Run>({
    id: string({ nonEmpty: true }),
    taskId: string({ nonEmpty: true }),
    suite: object<Run['suite']>({ name: string({ nonEmpty: true }), version: integer(1) }),
    configId: string({ nonEmpty: true }),
    configHash: sha256(),
    attempt: integer(1),
    round: optional(string({ pattern: ROUND_PATTERN, describe: 'a round name (letters, digits, ".", "_", "-")' })),
    status: oneOf(RUN_STATUSES),
    exitCode: optional(integer()),
    startedAt: isoDate(),
    durationMs: number({ min: 0 }),
    agentDurationMs: optional(number({ min: 0 })),
    stoppedWaiting: optional(boolean()),
    tokens: optional(
      object<TokenUsage>({
        input: count(),
        output: count(),
        cacheRead: optional(count()),
        cacheWrite: optional(count()),
      }),
    ),
    costUsd: optional(number({ min: 0 })),
    turns: optional(count()),
    toolCalls: optional(count()),
    acceptance: optional(commandResult()),
    build: optional(commandResult()),
    regression: optional(commandResult()),
    reference: optional(
      object<ReferenceCheck>({
        acceptance: boolean(),
        acceptanceCases: optional(count()),
        build: optional(boolean()),
        regression: optional(boolean()),
      }),
    ),
    error: optional(string()),
    cheating: optional(
      array(object<CheatingSign>({ kind: oneOf(CHEATING_SIGNS), match: string({ nonEmpty: true }), excerpt: string() })),
    ),
    artifacts: object<RunArtifacts>({
      diff: string({ nonEmpty: true }),
      trace: optional(string({ nonEmpty: true })),
      testLog: optional(string({ nonEmpty: true })),
      buildLog: optional(string({ nonEmpty: true })),
      regressionLog: optional(string({ nonEmpty: true })),
      referenceLog: optional(string({ nonEmpty: true })),
    }),
    env: object<RunEnvironment>({
      doki: string({ nonEmpty: true }),
      hostVersion: optional(string({ nonEmpty: true })),
      node: string({ nonEmpty: true }),
      platform: string({ nonEmpty: true }),
      sandbox: optional(string({ nonEmpty: true })),
    }),
  }),
);
