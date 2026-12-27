/**
 * A stored ISO 8601 time for people to read, e.g. `2026-12-25 14:00 (UTC+08:00)`; seconds only when not zero.
 * Uses the machine's time zone unless an IANA name such as `Asia/Shanghai` is given. Text that is not a time is
 * returned as it is.
 */
export function formatTime(iso: string, timeZone?: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'longOffset',
  }).formatToParts(time);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  const seconds = part('second') === '00' ? '' : `:${part('second')}`;
  // "GMT+08:00"; without an offset, "GMT+00:00" or just "GMT" depending on the runtime.
  const offset = part('timeZoneName').replace('GMT', '') || '+00:00';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}${seconds} (UTC${offset})`;
}
