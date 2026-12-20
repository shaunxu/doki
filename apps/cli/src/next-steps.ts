import type { AgentDetection, RepoInfo, SandboxStatus } from '@doki/core';
import type { ReportData } from '@doki/schema';

export interface Progress {
  repo: RepoInfo;
  agents: readonly AgentDetection[];
  sandboxes: readonly SandboxStatus[];
  platform: string;
  /** Whether doki.config exists, or why it cannot be read. */
  config: { found: boolean; error?: string };
  /** Why the ledger in .doki/ cannot be read, when it cannot. */
  ledgerError?: string;
  suites: readonly { name: string; version: number; taskCount: number }[];
  report: ReportData;
}

/**
 * What to do next, for someone setting doki up or coming back to it: what is missing on this machine,
 * then the first step of the workflow (init, mine, run, baseline, compare) not done yet.
 */
export function nextSteps(p: Progress): string[] {
  if (!p.repo.isGitRepo) return ['run doki inside the git repository you want to test agents on'];
  if (!p.repo.head) return ['commit some history first: doki builds tasks from past commits'];
  const steps: string[] = [];
  if (!p.agents.some((a) => a.installed)) {
    steps.push(`install and log in to an agent host: ${p.agents.map((a) => a.displayName).join(' or ')}`);
  }
  const forHere = p.sandboxes.filter((s) => s.autoOn.includes(p.platform));
  if (forHere.length > 0 && !forHere.some((s) => s.check.available)) {
    const fix = forHere.flatMap((s) => (s.check.available ? [] : [s.check.hint ?? s.check.reason]));
    steps.push(`make a sandbox work (${fix.join('; ')}), or run agents with --sandbox none`);
  }
  if (p.config.error) return [...steps, `fix doki.config: ${p.config.error}`];
  if (p.ledgerError) return [...steps, `fix the ledger in .doki/: ${p.ledgerError}`];
  if (!p.config.found) return [...steps, 'doki init   (creates .doki/ and doki.config; set the test command there)'];
  if (p.suites.length === 0) {
    return [...steps, 'doki mine --verify   (find past commits that can become tasks), then doki suite draft, doki suite review and doki suite save <name>'];
  }
  const suite = p.suites[0]!;
  const tested = p.report.suites.filter((s) => s.scorecards.length > 0);
  if (tested.length === 0) return [...steps, `doki run --suite ${suite.name} --config <id> --repeat 3   (agent configs are listed in doki.config)`];
  const unbased = tested.find((s) => !s.baselineConfigId);
  if (unbased) {
    const config = unbased.scorecards[0]!.configId;
    return [...steps, `doki baseline set --suite ${unbased.suite.name}@v${unbased.suite.version} --config ${config}   (the config others are compared with)`];
  }
  return [...steps, 'doki run another config on the same suite, then doki regress --suite <name> --config <id> and doki report --open'];
}
