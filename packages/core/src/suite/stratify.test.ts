import { describe, expect, it } from 'vitest';
import type { Difficulty, TaskType } from '@doki/schema';
import { apportion, stratify, type Stratifiable } from './stratify.ts';

interface Item extends Stratifiable {
  id: number;
}

const make = (n: number, type: TaskType, difficulty: Difficulty, module: string, start = 0): Item[] =>
  Array.from({ length: n }, (_, i) => ({
    id: start + i,
    type,
    difficulty,
    module,
    date: new Date(Date.UTC(2026, 0, 1 + start + i)).toISOString(),
  }));

const count = <K extends string>(items: Item[], key: (i: Item) => K) =>
  items.reduce<Record<string, number>>((acc, i) => ({ ...acc, [key(i)]: (acc[key(i)] ?? 0) + 1 }), {});

describe('apportion', () => {
  it('splits by share and always sums to the size', () => {
    expect(apportion({ easy: 0.3, medium: 0.45, hard: 0.25 }, 20)).toEqual({ easy: 6, medium: 9, hard: 5 });
    const q = apportion({ a: 1, b: 1, c: 1 }, 10);
    expect(q.a + q.b + q.c).toBe(10);
    expect(apportion({ a: 0, b: 0 }, 3)).toEqual({ a: 2, b: 1 });
  });
});

describe('stratify', () => {
  it('returns everything when the pool is smaller than the size', () => {
    const pool = make(3, 'bugfix', 'easy', 'a');
    expect(stratify(pool, { size: 10 })).toHaveLength(3);
    expect(stratify(pool, { size: 0 })).toEqual([]);
  });

  it('follows the difficulty mix when the pool allows it', () => {
    const pool = [...make(20, 'bugfix', 'easy', 'a'), ...make(20, 'bugfix', 'medium', 'b', 20), ...make(20, 'bugfix', 'hard', 'c', 40)];
    expect(count(stratify(pool, { size: 20 }), (i) => i.difficulty)).toEqual({ easy: 6, medium: 9, hard: 5 });
  });

  it('keeps task types in proportion to the pool', () => {
    const pool = [...make(30, 'bugfix', 'medium', 'a'), ...make(10, 'feature', 'medium', 'b', 30)];
    expect(count(stratify(pool, { size: 8 }), (i) => i.type)).toEqual({ bugfix: 6, feature: 2 });
  });

  it('spreads picks across modules', () => {
    const pool = [...make(10, 'bugfix', 'medium', 'auth'), ...make(1, 'bugfix', 'medium', 'billing', 10), ...make(1, 'bugfix', 'medium', 'search', 20)];
    const modules = stratify(pool, { size: 3 }).map((i) => i.module).sort();
    expect(modules).toEqual(['auth', 'billing', 'search']);
  });

  it('prefers newer items when everything else is equal', () => {
    const pool = make(10, 'bugfix', 'medium', '');
    expect(stratify(pool, { size: 3 }).map((i) => i.id)).toEqual([9, 8, 7]);
  });

  it('is deterministic and never picks the same item twice', () => {
    const pool = [...make(7, 'bugfix', 'easy', 'a'), ...make(5, 'feature', 'hard', 'b', 7), ...make(4, 'refactor', 'medium', 'c', 12)];
    const a = stratify(pool, { size: 10 });
    expect(stratify(pool, { size: 10 })).toEqual(a);
    expect(new Set(a.map((i) => i.id)).size).toBe(10);
  });
});
