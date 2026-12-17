import { array, commit, object, oneOf, optional, string, validator, type Check } from './validate.ts';

export const TASK_TYPES = ['bugfix', 'feature', 'refactor', 'test', 'other'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && (TASK_TYPES as readonly string[]).includes(value);
}

export function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === 'string' && (DIFFICULTIES as readonly string[]).includes(value);
}

/** One exam question, mined from a historical commit. */
export interface Task {
  id: string;
  /** Repository identifier (e.g. a remote URL). Omitted means the repository the ledger lives in. */
  repo?: string;
  /** Starting point: the parent of the reference commit. */
  baseCommit: string;
  /** The original commit whose tests judge the run. */
  referenceCommit: string;
  /** Instruction given to the agent. Must not leak the answer. */
  prompt: string;
  type: TaskType;
  difficulty: Difficulty;
  /** Code area the change belongs to, e.g. "auth". Used to spread a suite across modules. */
  module?: string;
  /** Acceptance test files, copied in only after the agent finishes. */
  testFiles: string[];
  /** Shell command that runs the acceptance tests; exit code 0 means pass. */
  testCommand: string;
}

export const taskCheck: Check = object<Task>({
  id: string({ nonEmpty: true }),
  repo: optional(string({ nonEmpty: true })),
  baseCommit: commit(),
  referenceCommit: commit(),
  prompt: string({ nonEmpty: true }),
  type: oneOf(TASK_TYPES),
  difficulty: oneOf(DIFFICULTIES),
  module: optional(string({ nonEmpty: true })),
  testFiles: array(string({ nonEmpty: true }), { nonEmpty: true }),
  testCommand: string({ nonEmpty: true }),
});

export const validateTask = validator<Task>(taskCheck, (task, issues) => {
  if (task.baseCommit === task.referenceCommit) {
    issues.push({ path: 'referenceCommit', message: 'must differ from baseCommit' });
  }
});
