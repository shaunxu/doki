import { array, integer, number, object, oneOf, optional, string, validator, type Check } from './validate.ts';

/** Reasons a run fails the correctness gate (layer 1) or is caught cheating (layer 2a). */
export const FAILURE_REASONS = [
  'tests-failed',
  'existing-tests-broken',
  'build-failed',
  'timeout',
  'agent-error',
  'cheating',
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** A non-fatal quality signal (layer 2). Codes are open-ended so new checks need no schema change. */
export interface VerdictWarning {
  /** e.g. "out-of-scope-edit", "diff-too-large". */
  code: string;
  message: string;
}

/** Cost and efficiency figures (layer 3), used for comparison only. */
export interface VerdictMetrics {
  durationMs: number;
  costUsd?: number;
  totalTokens?: number;
  turns?: number;
  toolCalls?: number;
  /**
   * Share of acceptance test cases that pass (0 to 1), an auxiliary figure: the outcome still needs all of them.
   * The denominator is the larger of the cases counted in this run and on the reference solution, so tests that
   * failed to load do not inflate it. Absent when the test output format is not recognised.
   */
  casePassRate?: number;
}

/**
 * - `passed`: every gate passed
 * - `failed`: at least one gate failed (see `failures`)
 * - `void`: not scored, e.g. the reference solution fails in this environment; excluded from pass rates
 */
export const VERDICT_OUTCOMES = ['passed', 'failed', 'void'] as const;
export type VerdictOutcome = (typeof VERDICT_OUTCOMES)[number];

/** The judge's ruling on one Run. */
export interface Verdict {
  runId: string;
  outcome: VerdictOutcome;
  /** Non-empty exactly when `outcome` is `failed`. */
  failures: FailureReason[];
  warnings: VerdictWarning[];
  metrics: VerdictMetrics;
}

const count = () => integer(0);
const ratio: Check = (value, path, issues) => {
  number({ min: 0 })(value, path, issues);
  if (typeof value === 'number' && value > 1) issues.push({ path, message: 'must be <= 1' });
};

export const validateVerdict = validator<Verdict>(
  object<Verdict>({
    runId: string({ nonEmpty: true }),
    outcome: oneOf(VERDICT_OUTCOMES),
    failures: array(oneOf(FAILURE_REASONS)),
    warnings: array(object<VerdictWarning>({ code: string({ nonEmpty: true }), message: string() })),
    metrics: object<VerdictMetrics>({
      durationMs: number({ min: 0 }),
      costUsd: optional(number({ min: 0 })),
      totalTokens: optional(count()),
      turns: optional(count()),
      toolCalls: optional(count()),
      casePassRate: optional(ratio),
    }),
  }),
  (verdict, issues) => {
    if (verdict.outcome !== 'failed' && verdict.failures.length > 0) {
      issues.push({ path: 'failures', message: `must be empty when the outcome is ${verdict.outcome}` });
    }
    if (verdict.outcome === 'failed' && verdict.failures.length === 0) {
      issues.push({ path: 'failures', message: 'must name at least one reason when the outcome is failed' });
    }
  },
);
