import { describe, expect, it } from 'vitest';
import { parseRound, parseSelection, parseTime } from './options.ts';

const local = (text: string) => new Date(text).toISOString();

describe('parseTime', () => {
  it('reads dates and times in local time unless a zone is given', () => {
    expect(parseTime('2026-12-25')).toBe(local('2026-12-25T00:00'));
    expect(parseTime('2026-12-25T14:00')).toBe(local('2026-12-25T14:00'));
    expect(parseTime('2026-12-25T14:00:30Z')).toBe('2026-12-25T14:00:30.000Z');
    expect(parseTime('2026-12-25T14:00+08:00')).toBe('2026-12-25T06:00:00.000Z');
  });

  it('rejects anything else', () => {
    for (const text of ['', '1', 'yesterday', '2026-13-01', '2026-12-25T25:00']) expect(() => parseTime(text)).toThrow('expected a date or time');
  });
});

describe('parseSelection', () => {
  it('tells round names from time ranges', () => {
    expect(parseSelection('r1')).toEqual({ round: 'r1' });
    expect(parseSelection('v0.2')).toEqual({ round: 'v0.2' });
    expect(parseSelection('2026-12-24..2026-12-25')).toEqual({ since: local('2026-12-24T00:00'), until: local('2026-12-25T00:00') });
    expect(parseSelection('..2026-12-25')).toEqual({ until: local('2026-12-25T00:00') });
    expect(parseSelection('2026-12-24..')).toEqual({ since: local('2026-12-24T00:00') });
  });

  it('rejects empty and malformed values', () => {
    for (const text of ['..', 'a..b', '2026-12-24..2026-12-25..2026-12-26', '']) expect(() => parseSelection(text)).toThrow();
    expect(() => parseRound('a b')).toThrow('expected letters');
  });
});
