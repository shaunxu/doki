import { describe, expect, it } from 'vitest';
import { anyOf, array, integer, isoDate, number, object, optional, record, string, validator } from './validate.ts';

interface Point {
  x: number;
  label?: string;
}

const validatePoint = validator<Point>(object<Point>({ x: number(), label: optional(string()) }));

describe('validator', () => {
  it('accepts valid input and returns it', () => {
    expect(validatePoint({ x: 1 })).toEqual({ ok: true, value: { x: 1 } });
    expect(validatePoint({ x: 1, label: 'a' }).ok).toBe(true);
  });

  it('reports missing, mistyped and unknown properties with paths', () => {
    const result = validatePoint({ label: 3, extra: true });
    expect(result).toEqual({
      ok: false,
      issues: [
        { path: 'x', message: 'is required' },
        { path: 'label', message: 'expected string, got number' },
        { path: 'extra', message: 'is not a known property' },
      ],
    });
  });

  it('rejects non-objects at the root', () => {
    expect(validatePoint(null)).toEqual({ ok: false, issues: [{ path: '', message: 'expected object, got null' }] });
    expect(validatePoint([]).ok).toBe(false);
  });

  it('builds nested paths through arrays and records', () => {
    const check = validator<unknown>(object<{ items: unknown; map: unknown }>({ items: array(integer()), map: record(string()) }));
    const result = check({ items: [1, 1.5], map: { a: 'ok', b: 2 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(['items[1]', 'map.b']);
  });

  it('runs refinements only when the shape is valid', () => {
    let called = 0;
    const check = validator<Point>(object<Point>({ x: number(), label: optional(string()) }), () => {
      called++;
    });
    check({ x: 'no' });
    expect(called).toBe(0);
    check({ x: 1 });
    expect(called).toBe(1);
  });

  it('checks numbers, strings, dates and unions', () => {
    const run = (c: ReturnType<typeof number>, v: unknown) => validator(c)(v).ok;
    expect(run(number(), Number.NaN)).toBe(false);
    expect(run(number({ min: 0 }), -1)).toBe(false);
    expect(run(integer(1), 0)).toBe(false);
    expect(run(string({ nonEmpty: true }), '  ')).toBe(false);
    expect(run(isoDate(), '2026-12-17T09:00:00Z')).toBe(true);
    expect(run(isoDate(), '2026-12-17T09:00:00.123+08:00')).toBe(true);
    expect(run(isoDate(), '2026-12-17')).toBe(false);
    expect(run(isoDate(), '2026-13-40T99:00:00Z')).toBe(false);
    expect(run(anyOf(string(), number()), 1)).toBe(true);
    expect(run(anyOf(string(), number()), null)).toBe(false);
  });
});
