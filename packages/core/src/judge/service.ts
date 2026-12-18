import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Run, Verdict } from '@doki/schema';
import { openLedger, type RunFilter } from '../ledger/ledger.ts';
import { judgeRun } from './judge.ts';
import { parseTestCounts, referenceAcceptanceOutput } from './test-counts.ts';

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

/**
 * Fills in test case counts a run recorded before doki counted them, from the logs kept with it.
 * Only for judging: the stored run is left as it is.
 */
export function withCountsFromLogs(run: Run, dir: string): Run {
  let result = run;
  if (run.acceptance && !run.acceptance.cases && run.artifacts.testLog) {
    const cases = parseTestCounts(readText(join(dir, run.artifacts.testLog)) ?? '');
    if (cases) result = { ...result, acceptance: { ...run.acceptance, cases } };
  }
  if (run.reference && run.reference.acceptanceCases === undefined && run.artifacts.referenceLog) {
    const section = referenceAcceptanceOutput(readText(join(dir, run.artifacts.referenceLog)) ?? '');
    const cases = section === undefined ? undefined : parseTestCounts(section);
    if (cases) result = { ...result, reference: { ...run.reference, acceptanceCases: cases.total } };
  }
  return result;
}

/** Re-judges stored runs (e.g. after the judging rules changed) and overwrites their verdicts. */
export function judgeStoredRuns(repo: string, filter: RunFilter = {}): Verdict[] {
  const ledger = openLedger(repo);
  try {
    return ledger.listRuns(filter).map((run) => {
      const verdict = judgeRun(withCountsFromLogs(run, ledger.runDir(run.id)));
      ledger.saveVerdict(verdict);
      return verdict;
    });
  } finally {
    ledger.close();
  }
}
