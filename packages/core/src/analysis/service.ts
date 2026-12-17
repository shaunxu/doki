import type { Baseline, RegressRules, ReportData, Run, Suite } from '@doki/schema';
import { loadProjectConfig } from '../config/load.ts';
import { judgeRun } from '../judge/judge.ts';
import { openLedger, type Ledger } from '../ledger/ledger.ts';
import { compareWithBaseline, type RegressReport } from './regress.ts';
import { buildScorecard, type RunResult, type Scorecard } from './scorecard.ts';

function resultsOf(ledger: Ledger, suite: Suite, runs: readonly Run[]): RunResult[] {
  const tasks = new Map(suite.tasks.map((t) => [t.id, t]));
  return runs.flatMap((run) => {
    const task = tasks.get(run.taskId);
    // Runs are judged when recorded; judge on the fly for runs from before judging existed.
    return task ? [{ run, task, verdict: ledger.getVerdict(run.id) ?? judgeRun(run) }] : [];
  });
}

function requireSuite(ledger: Ledger, name: string, version?: number): Suite {
  const suite = ledger.getSuite(name, version);
  if (!suite) throw new Error(`unknown suite "${version ? `${name}@v${version}` : name}"; see doki suite list`);
  return suite;
}

/** Runs of a config on a suite version, limited to the config's latest version (by hash). */
function latestRuns(ledger: Ledger, suite: Suite, configId: string, exclude: ReadonlySet<string> = new Set()): Run[] {
  const runs = ledger
    .listRuns({ suite: { name: suite.name, version: suite.version }, configId })
    .filter((r) => !exclude.has(r.id));
  const latest = runs.at(-1);
  if (!latest) throw new Error(`no runs of ${suite.name}@v${suite.version} with config "${configId}"; run doki run first`);
  return runs.filter((r) => r.configHash === latest.configHash);
}

export interface BaselineOptions {
  suite: string;
  /** Latest version when omitted. */
  suiteVersion?: number;
  configId: string;
  now?: () => Date;
}

/** Fixes the current runs of a config as the suite's baseline. */
export function setBaseline(repo: string, options: BaselineOptions): { baseline: Baseline; scorecard: Scorecard } {
  const ledger = openLedger(repo);
  try {
    const suite = requireSuite(ledger, options.suite, options.suiteVersion);
    const runs = latestRuns(ledger, suite, options.configId);
    const baseline: Baseline = {
      suite: { name: suite.name, version: suite.version },
      configId: options.configId,
      configHash: runs[0]!.configHash,
      createdAt: (options.now?.() ?? new Date()).toISOString(),
      runIds: runs.map((r) => r.id),
    };
    ledger.saveBaseline(baseline);
    const scorecard = buildScorecard(
      { suite: baseline.suite, configId: baseline.configId, configHash: baseline.configHash },
      resultsOf(ledger, suite, runs),
    );
    return { baseline, scorecard };
  } finally {
    ledger.close();
  }
}

export interface RegressOptions {
  suite: string;
  configId: string;
  /** Overrides `regress` in doki.config, which overrides the defaults. */
  rules?: RegressRules;
}

/**
 * Compares a config with the suite's baseline, on the baseline's suite version.
 * When it is the baseline's own config, only runs made after the baseline count.
 */
export async function regress(repo: string, options: RegressOptions): Promise<RegressReport> {
  const project = (await loadProjectConfig(repo))?.config ?? {};
  const ledger = openLedger(repo);
  try {
    const baseline = ledger.getBaseline(options.suite);
    if (!baseline) throw new Error(`suite "${options.suite}" has no baseline; set one with doki baseline set`);
    const suite = requireSuite(ledger, baseline.suite.name, baseline.suite.version);
    const baseRuns = baseline.runIds.map((id) => {
      const run = ledger.getRun(id);
      if (!run) throw new Error(`baseline run ${id} is missing from .doki/runs; set the baseline again`);
      return run;
    });
    const candidateRuns = latestRuns(ledger, suite, options.configId, new Set(baseline.runIds));
    return compareWithBaseline(
      { meta: { suite: baseline.suite, configId: baseline.configId, configHash: baseline.configHash }, results: resultsOf(ledger, suite, baseRuns) },
      {
        meta: { suite: baseline.suite, configId: options.configId, configHash: candidateRuns[0]!.configHash },
        results: resultsOf(ledger, suite, candidateRuns),
      },
      { ...project.regress, ...options.rules },
    );
  } finally {
    ledger.close();
  }
}

export interface ReportOptions {
  /** Only this suite (every version that has runs, or just `suiteVersion`). */
  suite?: string;
  suiteVersion?: number;
  now?: () => Date;
}

/** Scorecards of every config on every suite version with runs: the data behind `doki report`. */
export function collectReport(repo: string, options: ReportOptions = {}): ReportData {
  const ledger = openLedger(repo);
  try {
    const filter = options.suite
      ? { suite: { name: options.suite, ...(options.suiteVersion !== undefined ? { version: options.suiteVersion } : {}) } }
      : {};
    const groups = new Map<string, Run[]>();
    for (const run of ledger.listRuns(filter)) {
      // Suite names cannot contain "@", so this key is unambiguous.
      const key = `${run.suite.name}@${run.suite.version}`;
      groups.set(key, [...(groups.get(key) ?? []), run]);
    }
    const suites: ReportData['suites'] = [];
    for (const runs of groups.values()) {
      const { name, version } = runs[0]!.suite;
      const suite = ledger.getSuite(name, version);
      if (!suite) continue;
      const configIds = [...new Set(runs.map((r) => r.configId))].sort();
      const scorecards = configIds.map((configId) => {
        const latest = latestRuns(ledger, suite, configId);
        return buildScorecard({ suite: { name, version }, configId, configHash: latest[0]!.configHash }, resultsOf(ledger, suite, latest));
      });
      const baseline = ledger.getBaseline(name);
      suites.push({
        suite: { name, version },
        ...(baseline && baseline.suite.version === version ? { baselineConfigId: baseline.configId } : {}),
        scorecards,
      });
    }
    suites.sort((a, b) => a.suite.name.localeCompare(b.suite.name) || a.suite.version - b.suite.version);
    return { generatedAt: (options.now?.() ?? new Date()).toISOString(), suites };
  } finally {
    ledger.close();
  }
}
