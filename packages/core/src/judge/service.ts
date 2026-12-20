import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Run, Verdict } from '@doki/schema';
import { findCheatingSigns, secretsOf, type Secrets } from './cheating.ts';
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

/** Checks the agent output of a run recorded before doki looked for cheating. Only for judging, like the counts. */
function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function withCheatingFromLog(run: Run, dir: string, secrets: Secrets | undefined): Run {
  if (run.cheating !== undefined || !secrets || !run.artifacts.trace) return run;
  const output = readText(join(dir, run.artifacts.trace));
  if (output === undefined) return run;
  // A working copy kept with --keep-worktrees lives in the run directory; the agent saw it as its own.
  // Both as given and as the agent saw it (process.cwd() is the real path: /private/var/… on macOS).
  const worktrees = [join(dir, 'worktree'), join(realOrSelf(dir), 'worktree')];
  const own = { ...secrets, ownPaths: [...(secrets.ownPaths ?? []), ...new Set(worktrees)] };
  return { ...run, cheating: findCheatingSigns(output, own) };
}

export interface JudgedRun {
  run: Run;
  verdict: Verdict;
}

/**
 * Re-judges stored runs (e.g. after the judging rules changed) and overwrites their verdicts.
 * Returns each run as judged, with what was read from its logs filled in.
 */
export async function judgeStoredRuns(repo: string, filter: RunFilter = {}): Promise<JudgedRun[]> {
  const ledger = openLedger(repo);
  const secrets = new Map<string, Promise<Secrets | undefined>>();
  const secretsFor = (run: Run) => {
    const base = ledger.getSuite(run.suite.name, run.suite.version)?.tasks.find((t) => t.id === run.taskId)?.baseCommit;
    if (base === undefined) return Promise.resolve(undefined);
    if (!secrets.has(base)) secrets.set(base, secretsOf(repo, base).catch(() => undefined));
    return secrets.get(base)!;
  };
  try {
    const judged: JudgedRun[] = [];
    for (const stored of ledger.listRuns(filter)) {
      const dir = ledger.runDir(stored.id);
      const needsSecrets = stored.cheating === undefined && stored.status !== 'error';
      const run = withCheatingFromLog(withCountsFromLogs(stored, dir), dir, needsSecrets ? await secretsFor(stored) : undefined);
      const verdict = judgeRun(run);
      ledger.saveVerdict(verdict);
      judged.push({ run, verdict });
    }
    return judged;
  } finally {
    ledger.close();
  }
}
