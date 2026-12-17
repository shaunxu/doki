import { array, boolean, integer, number, object, oneOf, optional, string, validator } from './validate.ts';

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
}

/** The judge's ruling on one Run. */
export interface Verdict {
  runId: string;
  /** True only if every gate passed; then `failures` is empty. */
  passed: boolean;
  failures: FailureReason[];
  warnings: VerdictWarning[];
  metrics: VerdictMetrics;
}

const count = () => integer(0);

export const validateVerdict = validator<Verdict>(
  object<Verdict>({
    runId: string({ nonEmpty: true }),
    passed: boolean(),
    failures: array(oneOf(FAILURE_REASONS)),
    warnings: array(object<VerdictWarning>({ code: string({ nonEmpty: true }), message: string() })),
    metrics: object<VerdictMetrics>({
      durationMs: number({ min: 0 }),
      costUsd: optional(number({ min: 0 })),
      totalTokens: optional(count()),
      turns: optional(count()),
      toolCalls: optional(count()),
    }),
  }),
  (verdict, issues) => {
    if (verdict.passed && verdict.failures.length > 0) {
      issues.push({ path: 'failures', message: 'must be empty when passed is true' });
    }
    if (!verdict.passed && verdict.failures.length === 0) {
      issues.push({ path: 'failures', message: 'must name at least one reason when passed is false' });
    }
  },
);
