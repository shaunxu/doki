import type { Verdict } from '@doki/schema';
import { openLedger, type RunFilter } from '../ledger/ledger.ts';
import { judgeRun } from './judge.ts';

/** Re-judges stored runs (e.g. after the judging rules changed) and overwrites their verdicts. */
export function judgeStoredRuns(repo: string, filter: RunFilter = {}): Verdict[] {
  const ledger = openLedger(repo);
  try {
    return ledger.listRuns(filter).map((run) => {
      const verdict = judgeRun(run);
      ledger.saveVerdict(verdict);
      return verdict;
    });
  } finally {
    ledger.close();
  }
}
