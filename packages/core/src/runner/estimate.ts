import type { Run } from '@doki/schema';

/** How close an earlier run is to the planned ones, closest first. */
export const ESTIMATE_BASES = ['same-config', 'same-host', 'other-host'] as const;
export type EstimateBasis = (typeof ESTIMATE_BASES)[number];

export interface RunEstimate {
  /** e.g. `bugfix@v2`. */
  suite: string;
  configId: string;
  tasks: number;
  repeat: number;
  /** Agent runs planned: tasks × repeat. */
  runs: number;
  /** Expected total; absent when no earlier run of these tasks reported a cost. */
  costUsd?: number;
  /** Expected total time, including the reference checks; absent without earlier runs of these tasks. */
  durationMs?: number;
  /** How many earlier runs the estimate rests on, by how close they are. */
  basis: Record<EstimateBasis, number>;
  /** Planned tasks without an earlier run; they are assumed to be like the average of the others. */
  tasksWithoutHistory: number;
}

export interface EstimateInput {
  suite: string;
  configId: string;
  taskIds: readonly string[];
  repeat: number;
  /** Whether each reference solution is checked once first. */
  checkReference: boolean;
  /** Earlier runs; those of other tasks are ignored. */
  history: readonly { run: Run; basis: EstimateBasis }[];
}

const mean = (values: readonly number[]) => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : undefined);
const known = (values: readonly (number | undefined)[]) => values.filter((v) => v !== undefined);

/**
 * Expected cost and time of a `doki run`, from earlier runs of the same tasks. Pure.
 * Each task uses only its closest runs: those of the same config, else of the same host, else any.
 */
export function estimateRuns(input: EstimateInput): RunEstimate {
  const { taskIds, repeat } = input;
  const basis: RunEstimate['basis'] = { 'same-config': 0, 'same-host': 0, 'other-host': 0 };
  let tasksWithoutHistory = 0;
  const perTask = taskIds.map((taskId) => {
    // Runs doki could not complete say nothing about what the agent takes.
    const runs = input.history.filter(({ run }) => run.taskId === taskId && run.status !== 'error');
    const closest = ESTIMATE_BASES.find((b) => runs.some((r) => r.basis === b));
    if (closest === undefined) {
      tasksWithoutHistory++;
      return {};
    }
    const used = runs.filter((r) => r.basis === closest).map((r) => r.run);
    basis[closest] += used.length;
    return {
      costUsd: mean(known(used.map((r) => r.costUsd))),
      durationMs: mean(used.map((r) => r.durationMs)),
      // The reference check is not timed, but does the same as a run without the agent: checkout, setup and tests.
      checkMs: mean(known(used.map((r) => (r.agentDurationMs !== undefined ? Math.max(0, r.durationMs - r.agentDurationMs) : undefined)))),
    };
  });
  /** Total over every task, taking the average for tasks where the value is not known. */
  const total = (values: readonly (number | undefined)[]) => {
    const average = mean(known(values));
    return average === undefined ? undefined : average * taskIds.length;
  };
  const cost = total(perTask.map((t) => t.costUsd));
  const duration = total(perTask.map((t) => t.durationMs));
  const checks = input.checkReference ? (total(perTask.map((t) => t.checkMs)) ?? 0) : 0;
  return {
    suite: input.suite,
    configId: input.configId,
    tasks: taskIds.length,
    repeat,
    runs: taskIds.length * repeat,
    ...(cost !== undefined ? { costUsd: cost * repeat } : {}),
    ...(duration !== undefined ? { durationMs: Math.round(duration * repeat + checks) } : {}),
    basis,
    tasksWithoutHistory,
  };
}
