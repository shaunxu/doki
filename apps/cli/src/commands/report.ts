import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { DOKI_DIR, RUNS_DIR, createDoki } from '@doki/core';
import { renderReport } from '@doki/report';
import { describeSelection, type RunSelection } from '@doki/schema';
import type { CliContext } from '../context.ts';
import { parseRound, parseSelection, parseTime } from '../options.ts';
import { parseSuiteRef } from './run.ts';

interface ReportFlags {
  repo: string;
  suite?: string;
  round?: string;
  since?: string;
  until?: string;
  against?: RunSelection;
  out?: string;
  open?: boolean;
  json?: boolean;
}

export function registerReport(program: Command, { io, adapters }: CliContext): void {
  program
    .command('report')
    .description('Write a static HTML report: comparison matrix, cost against pass rate, failure reasons and every run per task')
    .option('-C, --repo <path>', 'repository', io.cwd)
    .option('--suite <name[@vN]>', 'only this suite (default: every suite with runs)')
    .option('--round <name>', 'only count the runs of this round (see doki run --round)', parseRound)
    .option('--since <time>', 'only count runs started at or after this time, e.g. 2026-12-25 or 2026-12-25T14:00', parseTime)
    .option('--until <time>', 'only count runs started before this time', parseTime)
    .option('--against <round|since..until>', 'compare the selected runs with those of another round or time range', parseSelection)
    .option('--out <file>', 'where to write the report (default: .doki/report.html)')
    .option('--open', 'open the report in the default browser')
    .option('--json', 'print the report data as JSON instead of writing HTML')
    .action(async (opts: ReportFlags) => {
      const doki = createDoki({ repo: opts.repo, adapters });
      const ref = opts.suite ? parseSuiteRef(opts.suite) : undefined;
      const select: RunSelection = {
        ...(opts.round !== undefined ? { round: opts.round } : {}),
        ...(opts.since !== undefined ? { since: opts.since } : {}),
        ...(opts.until !== undefined ? { until: opts.until } : {}),
      };
      if (opts.against && Object.keys(select).length === 0) {
        program.error('error: --against needs --round, --since or --until to select the runs to compare', { exitCode: 2 });
      }
      const data = doki.reportData({
        ...(ref ? { suite: ref.name, ...(ref.version !== undefined ? { suiteVersion: ref.version } : {}) } : {}),
        select,
        ...(opts.against ? { against: opts.against } : {}),
      });
      if (opts.json) {
        io.out(JSON.stringify(data, null, 2));
        return;
      }
      const out = opts.out ? resolve(io.cwd, opts.out) : resolve(doki.repo, DOKI_DIR, 'report.html');
      await mkdir(dirname(out), { recursive: true });
      // Links to run artifacts are relative, so the report keeps working when the repository moves.
      const runsHref = relative(dirname(out), resolve(doki.repo, DOKI_DIR, RUNS_DIR)).split(sep).join('/');
      await writeFile(out, renderReport(data, { runsHref }));
      const configs = new Set(data.suites.flatMap((s) => s.scorecards.map((c) => c.configId)));
      io.out(`Wrote ${relative(io.cwd, out) || out} (${data.suites.length} suite version(s), ${configs.size} config(s))`);
      if (data.selection) io.out(`Counted: ${describeSelection(data.selection)}`);
      if (data.against) io.out(`Compared with: ${describeSelection(data.against)}`);
      if (opts.open) io.open(out);
    });
}
