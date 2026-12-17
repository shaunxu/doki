import { integer, isoDate, number, object, oneOf, optional, sha256, string, validator } from './validate.ts';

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
}

/** Versions in effect when the run happened, so results stay comparable months later. */
export interface RunEnvironment {
  doki: string;
  hostVersion?: string;
  node: string;
  /** e.g. "linux-x64". */
  platform: string;
}

/** The Nth attempt of one Task under one Config. */
export interface Run {
  id: string;
  taskId: string;
  suite: { name: string; version: number };
  configId: string;
  /** SHA-256 of the full config (incl. file hashes), so edits to a config under the same id are visible. */
  configHash: string;
  /** 1-based attempt number within this task × config. */
  attempt: number;
  status: RunStatus;
  exitCode?: number;
  startedAt: string;
  durationMs: number;
  /** Fields below are reported by the host and may be missing for some adapters. */
  tokens?: TokenUsage;
  costUsd?: number;
  turns?: number;
  toolCalls?: number;
  artifacts: RunArtifacts;
  env: RunEnvironment;
}

const count = () => integer(0);

export const validateRun = validator<Run>(
  object<Run>({
    id: string({ nonEmpty: true }),
    taskId: string({ nonEmpty: true }),
    suite: object<Run['suite']>({ name: string({ nonEmpty: true }), version: integer(1) }),
    configId: string({ nonEmpty: true }),
    configHash: sha256(),
    attempt: integer(1),
    status: oneOf(RUN_STATUSES),
    exitCode: optional(integer()),
    startedAt: isoDate(),
    durationMs: number({ min: 0 }),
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
    artifacts: object<RunArtifacts>({
      diff: string({ nonEmpty: true }),
      trace: optional(string({ nonEmpty: true })),
      testLog: optional(string({ nonEmpty: true })),
    }),
    env: object<RunEnvironment>({
      doki: string({ nonEmpty: true }),
      hostVersion: optional(string({ nonEmpty: true })),
      node: string({ nonEmpty: true }),
      platform: string({ nonEmpty: true }),
    }),
  }),
);
