import { DIFFICULTIES, TASK_TYPES, type Difficulty, type TaskType } from '@doki/schema';

export interface Stratifiable {
  type: TaskType;
  difficulty: Difficulty;
  module?: string | undefined;
  /** ISO date; newer items are preferred. */
  date: string;
}

export interface StratifyOptions {
  size: number;
  /** Target share of each difficulty. Default 30% easy, 45% medium, 25% hard (6 / 9 / 5 of 20). */
  difficultyMix?: Record<Difficulty, number>;
}

export const DEFAULT_DIFFICULTY_MIX: Record<Difficulty, number> = { easy: 0.3, medium: 0.45, hard: 0.25 };

/** Splits `size` by `shares` with the largest-remainder method, so quotas always sum to `size`. */
export function apportion<K extends string>(shares: Record<K, number>, size: number): Record<K, number> {
  const keys = Object.keys(shares) as K[];
  const total = keys.reduce((sum, k) => sum + shares[k], 0);
  const exact = keys.map((k) => ({ k, value: total > 0 ? (shares[k] / total) * size : 0 }));
  const result = Object.fromEntries(exact.map(({ k, value }) => [k, Math.floor(value)])) as Record<K, number>;
  let left = size - keys.reduce((sum, k) => sum + result[k], 0);
  const order = [...exact].sort((a, b) => (b.value % 1) - (a.value % 1));
  for (let i = 0; left > 0 && order.length > 0; i++, left--) result[order[i % order.length]!.k]++;
  return result;
}

/**
 * Picks up to `size` items covering task types (in proportion to the pool),
 * difficulties (per `difficultyMix`) and modules (spread out), preferring newer ones.
 * Greedy and deterministic: each step takes the item that best fills the remaining type and
 * difficulty quotas; among equally good items, the least-used module wins, then the newest.
 */
export function stratify<T extends Stratifiable>(items: readonly T[], options: StratifyOptions): T[] {
  const size = Math.min(options.size, items.length);
  if (size <= 0) return [];
  const pool = [...items].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const typeShares = Object.fromEntries(TASK_TYPES.map((t) => [t, pool.filter((i) => i.type === t).length])) as Record<TaskType, number>;
  const typeQuota = apportion(typeShares, size);
  const difficultyQuota = apportion(options.difficultyMix ?? DEFAULT_DIFFICULTY_MIX, size);
  const typeCount = Object.fromEntries(TASK_TYPES.map((t) => [t, 0])) as Record<TaskType, number>;
  const difficultyCount = Object.fromEntries(DIFFICULTIES.map((d) => [d, 0])) as Record<Difficulty, number>;
  const moduleCount = new Map<string, number>();

  const chosen: T[] = [];
  const remaining = pool.map((item, rank) => ({ item, rank }));
  while (chosen.length < size) {
    let best = 0;
    let bestKey: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    remaining.forEach(({ item, rank }, i) => {
      const key: [number, number, number] = [
        typeQuota[item.type] - typeCount[item.type] + (difficultyQuota[item.difficulty] - difficultyCount[item.difficulty]),
        -(item.module ? (moduleCount.get(item.module) ?? 0) : 0),
        -rank,
      ];
      if (key[0] > bestKey[0] || (key[0] === bestKey[0] && (key[1] > bestKey[1] || (key[1] === bestKey[1] && key[2] > bestKey[2])))) {
        bestKey = key;
        best = i;
      }
    });
    const [{ item }] = remaining.splice(best, 1) as [{ item: T; rank: number }];
    chosen.push(item);
    typeCount[item.type]++;
    difficultyCount[item.difficulty]++;
    if (item.module) moduleCount.set(item.module, (moduleCount.get(item.module) ?? 0) + 1);
  }
  return chosen;
}
