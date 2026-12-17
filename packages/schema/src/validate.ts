/** One problem found while validating untrusted data. */
export interface ValidationIssue {
  /** Dotted path to the offending value, e.g. `tasks[2].baseCommit`; empty for the root. */
  path: string;
  message: string;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

/** Checks `value` at `path` and records problems in `issues`. */
export type Check = ((value: unknown, path: string, issues: ValidationIssue[]) => void) & {
  readonly optional?: true;
};

const kindOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

const join = (path: string, key: string): string => (path ? `${path}.${key}` : key);

export const COMMIT_PATTERN = /^[0-9a-f]{7,64}$/;
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function string(opts: { nonEmpty?: boolean; pattern?: RegExp; describe?: string } = {}): Check {
  return (value, path, issues) => {
    if (typeof value !== 'string') {
      issues.push({ path, message: `expected string, got ${kindOf(value)}` });
    } else if (opts.nonEmpty && value.trim() === '') {
      issues.push({ path, message: 'must not be empty' });
    } else if (opts.pattern && !opts.pattern.test(value)) {
      issues.push({ path, message: `expected ${opts.describe ?? `a string matching ${opts.pattern}`}` });
    }
  };
}

export const commit = (): Check => string({ pattern: COMMIT_PATTERN, describe: 'a lowercase hex commit hash' });
export const sha256 = (): Check => string({ pattern: SHA256_PATTERN, describe: 'a lowercase hex SHA-256 digest' });

export function isoDate(): Check {
  return (value, path, issues) => {
    if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
      issues.push({ path, message: 'expected an ISO 8601 timestamp with timezone' });
    }
  };
}

export function number(opts: { integer?: boolean; min?: number } = {}): Check {
  return (value, path, issues) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push({ path, message: `expected finite number, got ${kindOf(value)}` });
    } else if (opts.integer && !Number.isInteger(value)) {
      issues.push({ path, message: 'expected an integer' });
    } else if (opts.min !== undefined && value < opts.min) {
      issues.push({ path, message: `must be >= ${opts.min}` });
    }
  };
}

export const integer = (min?: number): Check => number(min === undefined ? { integer: true } : { integer: true, min });

export function boolean(): Check {
  return (value, path, issues) => {
    if (typeof value !== 'boolean') issues.push({ path, message: `expected boolean, got ${kindOf(value)}` });
  };
}

export function oneOf(values: readonly string[]): Check {
  return (value, path, issues) => {
    if (typeof value !== 'string' || !values.includes(value)) {
      issues.push({ path, message: `expected one of ${values.join(', ')}` });
    }
  };
}

export function anyOf(...checks: Check[]): Check {
  return (value, path, issues) => {
    for (const check of checks) {
      const local: ValidationIssue[] = [];
      check(value, path, local);
      if (local.length === 0) return;
    }
    issues.push({ path, message: `unexpected ${kindOf(value)}` });
  };
}

export function array(item: Check, opts: { nonEmpty?: boolean } = {}): Check {
  return (value, path, issues) => {
    if (!Array.isArray(value)) {
      issues.push({ path, message: `expected array, got ${kindOf(value)}` });
      return;
    }
    if (opts.nonEmpty && value.length === 0) issues.push({ path, message: 'must not be empty' });
    value.forEach((element, i) => item(element, `${path}[${i}]`, issues));
  };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Marks a property as optional: `undefined` or absent passes. */
export function optional(check: Check): Check {
  return Object.assign((value: unknown, path: string, issues: ValidationIssue[]) => {
    if (value !== undefined) check(value, path, issues);
  }, { optional: true as const });
}

/** A string-keyed map whose values all pass `item`. */
export function record(item: Check): Check {
  return (value, path, issues) => {
    if (!isPlainObject(value)) {
      issues.push({ path, message: `expected object, got ${kindOf(value)}` });
      return;
    }
    for (const [key, element] of Object.entries(value)) item(element, join(path, key), issues);
  };
}

/**
 * A strict object: every key of `T` needs a check, and unknown keys are rejected
 * so typos in hand-written files surface instead of being silently dropped.
 */
export function object<T extends object>(shape: { [K in keyof T]-?: Check }): Check {
  const entries = Object.entries(shape) as [string, Check][];
  return (value, path, issues) => {
    if (!isPlainObject(value)) {
      issues.push({ path, message: `expected object, got ${kindOf(value)}` });
      return;
    }
    for (const [key, check] of entries) {
      if (!(key in value) && !check.optional) {
        issues.push({ path: join(path, key), message: 'is required' });
      } else {
        check(value[key], join(path, key), issues);
      }
    }
    for (const key of Object.keys(value)) {
      if (!(key in shape)) issues.push({ path: join(path, key), message: 'is not a known property' });
    }
  };
}

/** Turns a check into a validator, with optional cross-field rules run once the shape is valid. */
export function validator<T>(
  check: Check,
  refine?: (value: T, issues: ValidationIssue[]) => void,
): (input: unknown) => ValidationResult<T> {
  return (input) => {
    const issues: ValidationIssue[] = [];
    check(input, '', issues);
    if (issues.length === 0 && refine) refine(input as T, issues);
    return issues.length === 0 ? { ok: true, value: input as T } : { ok: false, issues };
  };
}
