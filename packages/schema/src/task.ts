export const TASK_TYPES = ['bugfix', 'feature', 'refactor', 'test', 'other'] as const;

export type TaskType = (typeof TASK_TYPES)[number];

export function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && (TASK_TYPES as readonly string[]).includes(value);
}

/** One exam question, mined from a historical commit. */
export interface Task {
  id: string;
  /** Starting point: the parent of the reference commit. */
  baseCommit: string;
  /** The original commit whose tests judge the run. */
  referenceCommit: string;
  /** Instruction given to the agent. Must not leak the answer. */
  prompt: string;
  type: TaskType;
  /** Acceptance test files, copied in only after the agent finishes. */
  testFiles: string[];
  testCommand: string;
}
