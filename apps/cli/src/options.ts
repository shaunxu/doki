import { InvalidArgumentError } from 'commander';

/** Commander parser for non-negative integer options. */
export function parseCount(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError('expected a non-negative integer');
  return n;
}
