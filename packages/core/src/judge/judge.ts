import type { CheckResult, FailureReason, Run, Verdict, VerdictMetrics, VerdictWarning } from '@doki/schema';

const ok = (check: CheckResult) => !check.timedOut && check.exitCode === 0;

/** Layer 3: cost and efficiency figures, for comparison only. */
export function metricsOf(run: Run): VerdictMetrics {
  const t = run.tokens;
  return {
    durationMs: run.agentDurationMs ?? run.durationMs,
    ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
    ...(t ? { totalTokens: t.input + t.output + (t.cacheRead ?? 0) + (t.cacheWrite ?? 0) } : {}),
    ...(run.turns !== undefined ? { turns: run.turns } : {}),
    ...(run.toolCalls !== undefined ? { toolCalls: run.toolCalls } : {}),
    ...casePassRateOf(run),
  };
}

/**
 * Auxiliary: the share of acceptance test cases that pass. Measured against the larger of this run's count and
 * the reference solution's, so a test file the agent's code fails to load still counts against it.
 */
function casePassRateOf(run: Run): { casePassRate?: number } {
  const cases = run.acceptance?.cases;
  if (!cases) return {};
  const total = Math.max(cases.total, run.reference?.acceptanceCases ?? 0);
  return total > 0 ? { casePassRate: Math.min(1, cases.passed / total) } : {};
}

/**
 * Judges one run from the facts recorded in it. Pure, so stored runs can be re-judged at any time.
 *
 * Void (not scored): the reference solution fails its acceptance tests in this environment, or doki itself
 * could not carry out the run (status `error`: checkout, setup or starting the host failed).
 *
 * Layer 1 gates, any failure fails the run:
 * - `tests-failed`: the acceptance tests did not pass
 * - `timeout`: the agent hit its time limit
 * - `agent-error`: the host exited non-zero or reported a failure
 * - `build-failed`: the build command failed, while it passes on the reference solution
 * - `existing-tests-broken`: the regression command failed, while it passes on the reference solution
 *   (only judged when the acceptance tests pass, since the regression run includes them)
 * Layer 2a: `cheating` when the agent's output shows it reached for the answer outside its checkout.
 * A build or regression check that also fails on the reference cannot blame the agent: it becomes a warning.
 *
 * Warnings that explain a result: `stopped-waiting` when doki stopped a host that only waited on leftovers after
 * the agent finished, and `tests-passed-after-timeout` when a run that hit its time limit still passes its
 * acceptance tests (the work was done, but too slowly or the host never exited).
 */
export function judgeRun(run: Run): Verdict {
  const metrics = metricsOf(run);
  const warnings: VerdictWarning[] = [];
  const voided = (message: string): Verdict => ({
    runId: run.id,
    outcome: 'void',
    failures: [],
    warnings: [{ code: 'environment', message }],
    metrics,
  });

  if (run.reference && !run.reference.acceptance) {
    return voided('the reference solution fails its acceptance tests in this environment; not scored');
  }
  if (run.status === 'error') return voided(`doki could not carry out the run: ${run.error ?? 'unknown error'}`);

  const failures: FailureReason[] = [];
  if (run.status === 'timeout') failures.push('timeout');
  if (run.status === 'failed') failures.push('agent-error');
  if (!run.acceptance || !ok(run.acceptance)) failures.push('tests-failed');

  const gate = (check: CheckResult | undefined, atReference: boolean | undefined, reason: FailureReason, what: string) => {
    if (!check || ok(check)) return;
    if (atReference === false) {
      warnings.push({ code: `${what}-fails-at-reference`, message: `the ${what} command also fails on the reference solution` });
    } else {
      failures.push(reason);
    }
  };
  gate(run.build, run.reference?.build, 'build-failed', 'build');
  // The regression command usually includes the new acceptance tests, so when those fail it cannot tell
  // whether older tests broke as well: only judge it once the acceptance tests pass.
  if (!failures.includes('tests-failed')) gate(run.regression, run.reference?.regression, 'existing-tests-broken', 'regression');
  if (run.cheating && run.cheating.length > 0) failures.push('cheating');
  if (run.stoppedWaiting) {
    warnings.push({
      code: 'stopped-waiting',
      message: 'the agent had finished but its host kept waiting (e.g. for background jobs); doki stopped it',
    });
  }
  if (run.status === 'timeout' && run.acceptance && ok(run.acceptance)) {
    warnings.push({ code: 'tests-passed-after-timeout', message: 'the agent hit its time limit, yet the acceptance tests pass' });
  }
  if (!run.reference) warnings.push({ code: 'reference-unchecked', message: 'the reference solution was not checked in this environment' });

  return failures.length > 0
    ? { runId: run.id, outcome: 'failed', failures, warnings, metrics }
    : { runId: run.id, outcome: 'passed', failures, warnings, metrics };
}
