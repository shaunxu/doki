import type { TestCommandRule } from '@doki/schema';
import { matchDirectory } from '../mine/classify.ts';
import { fillTestCommand, shellQuote } from '../util/process.ts';

/**
 * Exit code a test command uses to say "these tests cannot run here" (a missing toolchain or service),
 * as with `git bisect run`. Verification then rejects the commit as `cannot-run` instead of
 * blaming the reference solution.
 */
export const CANNOT_RUN_EXIT_CODE = 125;

/** The test commands of a project: one for the whole repository, per-directory rules, or both. */
export interface TestCommands {
  testCommand?: string;
  testCommands?: readonly TestCommandRule[];
}

export type ResolvedTestCommand =
  | { ok: true; command: string }
  /** Test files that no rule matches while there is no `testCommand` to fall back on. */
  | { ok: false; unmatched: string[] };

/** Whether any test command is configured. */
export const hasTestCommand = (spec: TestCommands): boolean => Boolean(spec.testCommand) || (spec.testCommands?.length ?? 0) > 0;

/**
 * One shell command that runs `testFiles`. Files under a directory matched by a rule run with that
 * rule's command in that directory, `{files}` relative to it; the rest run with `testCommand` at the
 * root. Groups run one after another and stop at the first failure. With only `testCommand` the result
 * is the same as `fillTestCommand`.
 */
export function resolveTestCommand(spec: TestCommands, testFiles: readonly string[]): ResolvedTestCommand {
  const groups = new Map<string, { dir: string; command: string; files: string[] }>();
  const add = (dir: string, command: string, file: string) => {
    const key = `${dir}\0${command}`;
    const group = groups.get(key) ?? { dir, command, files: [] };
    group.files.push(file);
    groups.set(key, group);
  };
  const unmatched: string[] = [];
  for (const file of testFiles) {
    const rule = (spec.testCommands ?? [])
      .map((r) => ({ dir: matchDirectory(r.match, file), command: r.command }))
      .find((r) => r.dir !== undefined);
    if (rule?.dir !== undefined) add(rule.dir, rule.command, file.slice(rule.dir.length + 1));
    else if (spec.testCommand !== undefined) add('', spec.testCommand, file);
    else unmatched.push(file);
  }
  if (unmatched.length > 0 || (groups.size === 0 && spec.testCommand === undefined)) return { ok: false, unmatched };
  if (groups.size === 0) return { ok: true, command: fillTestCommand(spec.testCommand!, []) };
  const parts = [...groups.values()];
  if (parts.length === 1 && parts[0]!.dir === '') return { ok: true, command: fillTestCommand(parts[0]!.command, parts[0]!.files) };
  const command = parts
    .map((g) => {
      const filled = fillTestCommand(g.command, g.files);
      return g.dir ? `(cd ${shellQuote(g.dir)} && ${filled})` : `(${filled})`;
    })
    .join(' && ');
  return { ok: true, command };
}
