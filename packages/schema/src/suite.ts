import { taskCheck, type Task } from './task.ts';
import { array, integer, isoDate, object, string, validator } from './validate.ts';

/**
 * A fixed exam paper. A published version never changes: adding or removing
 * tasks produces a new version via `reviseSuite`, so old results stay comparable.
 */
export interface Suite {
  /** e.g. "bugfix". Lowercase letters, digits and dashes. */
  name: string;
  /** Starts at 1 and only grows. */
  version: number;
  createdAt: string;
  tasks: readonly Task[];
}

/** The stable reference to one suite version, e.g. `bugfix@v2`. */
export function suiteRef(suite: Pick<Suite, 'name' | 'version'>): string {
  return `${suite.name}@v${suite.version}`;
}

/** Returns the next version of `suite` with a new task list; `suite` itself is untouched. */
export function reviseSuite(suite: Suite, tasks: readonly Task[], createdAt: string): Suite {
  return { name: suite.name, version: suite.version + 1, createdAt, tasks: [...tasks] };
}

export const SUITE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export const validateSuite = validator<Suite>(
  object<Suite>({
    name: string({ pattern: SUITE_NAME_PATTERN, describe: 'lowercase letters, digits and dashes' }),
    version: integer(1),
    createdAt: isoDate(),
    tasks: array(taskCheck, { nonEmpty: true }),
  }),
  (suite, issues) => {
    const seen = new Set<string>();
    suite.tasks.forEach((task, i) => {
      if (seen.has(task.id)) issues.push({ path: `tasks[${i}].id`, message: `duplicate task id "${task.id}"` });
      seen.add(task.id);
    });
  },
);
