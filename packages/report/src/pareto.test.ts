import { describe, expect, it } from 'vitest';
import { paretoFront } from './pareto.ts';

const ids = (points: Parameters<typeof paretoFront>[0]) => paretoFront(points).map((p) => p.id);

describe('paretoFront', () => {
  it('keeps the configs no other beats on both cost and pass rate, cheapest first', () => {
    expect(
      ids([
        { id: 'cheap-weak', cost: 0.1, passRate: 0.5 },
        { id: 'pricey-strong', cost: 1, passRate: 0.95 },
        { id: 'balanced', cost: 0.4, passRate: 0.85 },
        { id: 'dominated', cost: 0.5, passRate: 0.8 },
        { id: 'worst', cost: 2, passRate: 0.4 },
      ]),
    ).toEqual(['cheap-weak', 'balanced', 'pricey-strong']);
  });

  it('drops a point beaten on one axis and tied on the other', () => {
    expect(ids([{ id: 'a', cost: 1, passRate: 0.8 }, { id: 'b', cost: 1, passRate: 0.9 }])).toEqual(['b']);
    expect(ids([{ id: 'a', cost: 1, passRate: 0.8 }, { id: 'b', cost: 2, passRate: 0.8 }])).toEqual(['a']);
  });

  it('keeps identical points and handles trivial input', () => {
    expect(ids([{ id: 'b', cost: 1, passRate: 0.8 }, { id: 'a', cost: 1, passRate: 0.8 }])).toEqual(['a', 'b']);
    expect(ids([{ id: 'only', cost: 0, passRate: 0 }])).toEqual(['only']);
    expect(ids([])).toEqual([]);
  });
});
