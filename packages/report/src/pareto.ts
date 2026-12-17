export interface ParetoPoint {
  id: string;
  /** Lower is better. */
  cost: number;
  /** Higher is better. */
  passRate: number;
}

/**
 * The points no other point beats on both axes: nothing is at least as cheap and at least as good while
 * being strictly better on one of them. Returned cheapest first; equal points are all kept.
 */
export function paretoFront(points: readonly ParetoPoint[]): ParetoPoint[] {
  const dominated = (p: ParetoPoint) =>
    points.some((q) => q.cost <= p.cost && q.passRate >= p.passRate && (q.cost < p.cost || q.passRate > p.passRate));
  return points.filter((p) => !dominated(p)).sort((a, b) => a.cost - b.cost || b.passRate - a.passRate || a.id.localeCompare(b.id));
}
