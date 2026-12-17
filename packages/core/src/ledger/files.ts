import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import type { ValidationResult } from '@doki/schema';

/**
 * Version of the on-disk record format. Every ledger file carries it as `schemaVersion`.
 * Bump it only together with an upgrade step in `readRecord` for older files.
 */
export const LEDGER_FORMAT_VERSION = 1;

/** A ledger file that exists but cannot be used: bad JSON, a newer format, or data failing validation. */
export class LedgerFileError extends Error {
  readonly file: string;
  constructor(file: string, message: string) {
    super(`${file}: ${message}`);
    this.name = 'LedgerFileError';
    this.file = file;
  }
}

export function describeIssues(result: ValidationResult<unknown>): string {
  if (result.ok) return '';
  return result.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
}

/** Missing, or a path through a plain file (e.g. a stray `.DS_Store` where a directory is expected). */
export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Reads a ledger record, checks its format version and validates the payload.
 * Returns undefined when the file does not exist. `base` only shortens paths in error messages.
 */
export function readRecord<T>(path: string, validate: (value: unknown) => ValidationResult<T>, base: string): T | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  const shown = relative(base, path) || path;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new LedgerFileError(shown, `not valid JSON (${(error as Error).message})`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new LedgerFileError(shown, 'expected a JSON object');
  }
  const { schemaVersion, ...payload } = data as Record<string, unknown>;
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new LedgerFileError(shown, 'missing or invalid "schemaVersion"');
  }
  if (schemaVersion > LEDGER_FORMAT_VERSION) {
    throw new LedgerFileError(
      shown,
      `schemaVersion ${schemaVersion} is newer than this doki supports (${LEDGER_FORMAT_VERSION}); upgrade doki`,
    );
  }
  const result = validate(payload);
  if (!result.ok) throw new LedgerFileError(shown, describeIssues(result));
  return result.value;
}

function serialize(value: object): string {
  return `${JSON.stringify({ schemaVersion: LEDGER_FORMAT_VERSION, ...value }, null, 2)}\n`;
}

function tempPathFor(path: string): string {
  return `${path}.tmp-${randomBytes(4).toString('hex')}`;
}

/** Writes a record atomically: readers see either the old file or the complete new one. */
export function writeRecord(path: string, value: object): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = tempPathFor(path);
  try {
    writeFileSync(temp, serialize(value));
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Writes a record atomically, failing if the file already exists (even under a concurrent writer).
 * Returns false instead of writing when it exists.
 */
export function createRecord(path: string, value: object): boolean {
  mkdirSync(dirname(path), { recursive: true });
  const temp = tempPathFor(path);
  try {
    writeFileSync(temp, serialize(value));
    linkSync(temp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}
