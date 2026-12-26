import { describeSelection, type Baseline, type RegressRules, type ReportData, type Run, type RunSelection, type Suite } from '@doki/schema';
import { loadProjectConfig } from '../config/load.ts';
import { judgeRun } from '../judge/judge.ts';
import { openLedger, type Ledger } from '../ledger/ledger.ts';
import { compareRuns } from './compare.ts';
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
  /** Only count these runs. Default: all. */
  select?: RunSelection;
  /** Compare the selected runs with these. Needs `select`; the two must not share runs. */
  against?: RunSelection;
  now?: () => Date;
}

const isEmpty = (s: RunSelection) => s.round === undefined && s.since === undefined && s.until === undefined;

/** The runs in the selection. Throws when it names a round or range without any. */
function selectRuns(runs: readonly Run[], selection: RunSelection): Run[] {
  const since = selection.since === undefined ? -Infinity : Date.parse(selection.since);
  const until = selection.until === undefined ? Infinity : Date.parse(selection.until);
  if (Number.isNaN(since) || Number.isNaN(until)) throw new Error(`invalid time range: ${describeSelection(selection)}`);
  const selected = runs.filter((run) => {
    const at = Date.parse(run.startedAt);
    return (selection.round === undefined || run.round === selection.round) && at >= since && at < until;
  });
  if (selected.length === 0 && !isEmpty(selection)) {
    const known = roundsOf(runs);
    const hint = selection.round === undefined ? '' : `; rounds with runs: ${known.join(', ') || 'none (name one with doki run --round)'}`;
    throw new Error(`no runs match ${describeSelection(selection)}${hint}`);
  }
  return selected;
}

/** Round names in order of their first run. */
const roundsOf = (runs: readonly Run[]) => [...new Set(runs.flatMap((r) => (r.round !== undefined ? [r.round] : [])))];

function groupBy<K>(runs: readonly Run[], key: (run: Run) => K): Map<K, Run[]> {
  const groups = new Map<K, Run[]>();
  for (const run of runs) {
    const group = groups.get(key(run));
    if (group) group.push(run);
    else groups.set(key(run), [run]);
  }
  return groups;
}

// Suite names cannot contain "@", so this key is unambiguous.
const suiteKey = (run: Run) => `${run.suite.name}@${run.suite.version}`;

/** Per config, sorted by id: its runs under its latest version (by hash) among the given runs. */
function runsByConfig(runs: readonly Run[]): Map<string, Run[]> {
  return new Map(
    [...groupBy(runs, (r) => r.configId)]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, all]) => [id, all.filter((r) => r.configHash === all.at(-1)!.configHash)]),
  );
}

/** Scorecards of every config on every suite version with runs: the data behind `doki report`. */
export function collectReport(repo: string, options: ReportOptions = {}): ReportData {
  const { select = {}, against } = options;
  if (against && isEmpty(select)) throw new Error('to compare rounds, also select the runs to compare (a round or a time range)');
  const ledger = openLedger(repo);
  try {
    const filter = options.suite
      ? { suite: { name: options.suite, ...(options.suiteVersion !== undefined ? { version: options.suiteVersion } : {}) } }
      : {};
    const all = ledger.listRuns(filter);
    const selected = selectRuns(all, select);
    const others = against ? selectRuns(all, against) : [];
    const shared = new Set(selected.map((r) => r.id));
    const overlap = others.filter((r) => shared.has(r.id)).length;
    if (against && overlap > 0) {
      throw new Error(`${describeSelection(select)} and ${describeSelection(against)} share ${overlap} run(s); choose selections that do not overlap`);
    }
    const otherSuites = groupBy(others, suiteKey);
    const suites: ReportData['suites'] = [];
    for (const [key, runs] of groupBy(selected, suiteKey)) {
      const { name, version } = runs[0]!.suite;
      const suite = ledger.getSuite(name, version);
      if (!suite) continue;
      const sidesOf = (side: readonly Run[]) =>
        new Map([...runsByConfig(side)].map(([id, rs]) => [id, { configHash: rs[0]!.configHash, results: resultsOf(ledger, suite, rs), runs: rs }]));
      const current = sidesOf(runs);
      const rounds = roundsOf([...current.values()].flatMap((c) => c.runs).sort((a, b) => a.startedAt.localeCompare(b.startedAt)));
      const baseline = ledger.getBaseline(name);
      const entry: ReportData['suites'][number] = {
        suite: { name, version },
        ...(baseline && baseline.suite.version === version ? { baselineConfigId: baseline.configId } : {}),
        ...(rounds.length > 0 ? { rounds } : {}),
        scorecards: [...current].map(([configId, side]) =>
          buildScorecard({ suite: { name, version }, configId, configHash: side.configHash }, side.results),
        ),
      };
      if (against) {
        const before = sidesOf(otherSuites.get(key) ?? []);
        entry.comparison = [...new Set([...before.keys(), ...current.keys()])].sort().map((id) => compareRuns(id, before.get(id), current.get(id)));
      }
      suites.push(entry);
    }
    suites.sort((a, b) => a.suite.name.localeCompare(b.suite.name) || a.suite.version - b.suite.version);
    return {
      generatedAt: (options.now?.() ?? new Date()).toISOString(),
      ...(isEmpty(select) ? {} : { selection: select }),
      ...(against ? { against } : {}),
      suites,
    };
  } finally {
    ledger.close();
  }
}
