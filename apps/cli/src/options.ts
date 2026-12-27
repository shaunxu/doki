import { InvalidArgumentError, Option } from 'commander';
import { ROUND_PATTERN, type RunSelection } from '@doki/schema';

/** Commander parser for non-negative integer options. */
export function parseCount(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError('expected a non-negative integer');
  return n;
}

/** Commander parser for positive integer options. */
export function parsePositive(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError('expected a positive integer');
  return n;
}

/** Commander parser for an amount in US dollars. */
export function parseDollars(value: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n) || n < 0) throw new InvalidArgumentError('expected an amount in US dollars, e.g. 2.5');
  return n;
}

/** Commander parser for a round name. */
export function parseRound(value: string): string {
  if (!ROUND_PATTERN.test(value)) throw new InvalidArgumentError('expected letters, digits, ".", "_" and "-", without ".."');
  return value;
}

const TIME = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** Commander parser for a point in time, as ISO 8601 in UTC. Without a zone it is local; a date alone is its midnight. */
export function parseTime(value: string): string {
  const match = TIME.exec(value);
  // A bare date would be read as midnight UTC, unlike a date with a time.
  const time = match ? new Date(match[2] ? value : `${value}T00:00`) : undefined;
  if (!time || Number.isNaN(time.getTime())) throw new InvalidArgumentError('expected a date or time such as 2026-12-25 or 2026-12-25T14:00');
  return time.toISOString();
}

/** Commander parser for a round name or a time range: `<since>..<until>`, either end may be left out. */
export function parseSelection(value: string): RunSelection {
  const parts = value.split('..');
  if (parts.length === 1) return { round: parseRound(value) };
  const [since, until] = parts;
  if (parts.length > 2 || (!since && !until)) throw new InvalidArgumentError('expected a round name or a time range such as 2026-12-24..2026-12-25');
  return { ...(since ? { since: parseTime(since) } : {}), ...(until ? { until: parseTime(until) } : {}) };
}

/** Values of the options in `selectionOptions`. */
export interface SelectionFlags {
  round?: string;
  since?: string;
  until?: string;
}

/** `--round`, `--since` and `--until`, the same for every command that works on recorded runs. */
export const selectionOptions = (): Option[] => [
  new Option('--round <name>', 'only count the runs of this round (see doki run --round)').argParser(parseRound),
  new Option('--since <time>', 'only count runs started at or after this time, e.g. 2026-12-25 or 2026-12-25T14:00').argParser(parseTime),
  new Option('--until <time>', 'only count runs started before this time').argParser(parseTime),
];

export function toSelection({ round, since, until }: SelectionFlags): RunSelection {
  return {
    ...(round !== undefined ? { round } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
  };
}
