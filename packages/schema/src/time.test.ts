import { describe, expect, it } from 'vitest';
import { formatTime } from './index.ts';

describe('formatTime', () => {
  it('shows the time in the zone with its offset', () => {
    expect(formatTime('2026-12-25T06:00:00.000Z', 'Asia/Shanghai')).toBe('2026-12-25 14:00 (UTC+08:00)');
    expect(formatTime('2026-12-25T06:00:00Z', 'UTC')).toBe('2026-12-25 06:00 (UTC+00:00)');
    expect(formatTime('2026-12-25T14:00:00+08:00', 'UTC')).toBe('2026-12-25 06:00 (UTC+00:00)');
  });

  it('moves to the next or previous day, with midnight as 00:00', () => {
    expect(formatTime('2026-12-31T16:00:00Z', 'Asia/Shanghai')).toBe('2027-01-01 00:00 (UTC+08:00)');
    expect(formatTime('2027-01-01T03:00:00Z', 'America/New_York')).toBe('2026-12-31 22:00 (UTC-05:00)');
  });

  it('handles offsets that are not whole hours', () => {
    expect(formatTime('2026-12-25T06:00:00Z', 'Asia/Kathmandu')).toBe('2026-12-25 11:45 (UTC+05:45)');
    expect(formatTime('2026-12-25T06:00:00Z', 'America/St_Johns')).toBe('2026-12-25 02:30 (UTC-03:30)');
  });

  it('uses the offset in force at that time, telling the repeated hour apart', () => {
    expect(formatTime('2026-07-01T12:00:00Z', 'America/New_York')).toBe('2026-07-01 08:00 (UTC-04:00)');
    expect(formatTime('2026-11-01T05:30:00Z', 'America/New_York')).toBe('2026-11-01 01:30 (UTC-04:00)');
    expect(formatTime('2026-11-01T06:30:00Z', 'America/New_York')).toBe('2026-11-01 01:30 (UTC-05:00)');
  });

  it('shows seconds only when there are any', () => {
    expect(formatTime('2026-12-25T06:00:07.500Z', 'UTC')).toBe('2026-12-25 06:00:07 (UTC+00:00)');
  });

  it('defaults to the local zone', () => {
    const local = new Date(2026, 11, 25, 14, 0).toISOString();
    expect(formatTime(local)).toMatch(/^2026-12-25 14:00 \(UTC[+-]\d{2}:\d{2}\)$/);
  });

  it('returns text that is not a time unchanged', () => {
    expect(formatTime('soon')).toBe('soon');
  });
});
