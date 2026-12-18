import { array, boolean, commit, object, oneOf, optional, string, validator, type Check } from './validate.ts';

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

/**
 * Declarations in one file that the acceptance tests rely on. Shown to the agent with the prompt,
 * so a correct solution is not failed for picking other names or signatures than the original.
 */
export interface TaskInterface {
  /** Path relative to the repository root. */
  path: string;
  /** The file does not exist at the base commit. */
  newFile?: boolean;
  /** Declaration lines only (no bodies), e.g. `export function sum(a: number, b: number): number`. */
  declarations: string[];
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
  /** Code the acceptance tests call, shown to the agent after the prompt. Editable in the draft. */
  interface?: TaskInterface[];
  /** Acceptance test files, copied in only after the agent finishes. */
  testFiles: string[];
  /**
   * Files the acceptance tests read (fixtures, snapshots, ...), copied in with them after the agent finishes.
   * Not passed to the test command.
   */
  supportFiles?: string[];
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
  interface: optional(
    array(
      object<TaskInterface>({
        path: string({ nonEmpty: true }),
        newFile: optional(boolean()),
        declarations: array(string({ nonEmpty: true }), { nonEmpty: true }),
      }),
    ),
  ),
  testFiles: array(string({ nonEmpty: true }), { nonEmpty: true }),
  supportFiles: optional(array(string({ nonEmpty: true }))),
  testCommand: string({ nonEmpty: true }),
});

export const validateTask = validator<Task>(taskCheck, (task, issues) => {
  if (task.baseCommit === task.referenceCommit) {
    issues.push({ path: 'referenceCommit', message: 'must differ from baseCommit' });
  }
});
