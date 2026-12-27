import { InvalidArgumentError, type Command } from 'commander';
import { DIFFICULTIES, TASK_TYPES, formatTime, type Difficulty, type TaskType } from '@doki/schema';
import { DraftRejectedError, createDoki, draftPath, hasTestCommand, resolveTestCommand, type DraftReview, type TestCommands } from '@doki/core';
import type { CliContext, CliIO } from '../context.ts';
import { parsePositive } from '../options.ts';

function printReview(io: CliIO, review: DraftReview): void {
  for (const error of review.errors) io.out(`  ✗ ${error.path}: ${error.message}`);
  review.items.forEach((item, i) => {
    const task = review.tasks.find((t) => t.id === item.id);
    const mark = item.errors.length > 0 ? '✗' : item.warnings.length > 0 ? '!' : '✓';
    const meta = task ? `  ${task.type} / ${task.difficulty}${task.module ? ` / ${task.module}` : ''}` : '';
    io.out(`${String(i + 1).padStart(3)}. ${mark} ${item.id}${meta}`);
    if (task) io.out(`       ${task.prompt.split('\n')[0]}`);
    if (task?.supportFiles?.length) io.out(`       test data: ${task.supportFiles.join(', ')}`);
    for (const file of task?.interface ?? []) {
      const names = file.declarations.length;
      io.out(`       interface: ${file.path}${file.newFile ? ' (new file)' : ''}, ${names} declaration${names === 1 ? '' : 's'}`);
    }
    for (const e of item.errors) io.out(`       ✗ ${e.path}: ${e.message}`);
    for (const w of item.warnings) {
      io.out(`       ! prompt ${w.message}`);
      if (w.excerpt) io.out(`         > ${w.excerpt}`);
    }
  });
  const errors = review.errors.length + review.items.reduce((n, i) => n + i.errors.length, 0);
  const warnings = review.items.reduce((n, i) => n + i.warnings.length, 0);
  io.out('');
  io.out(`${review.items.length} tasks, ${errors} errors, ${warnings} warnings`);
}

const choice =
  <T extends string>(values: readonly T[], label: string) =>
  (value: string): T => {
    if (!(values as readonly string[]).includes(value)) {
      throw new InvalidArgumentError(`invalid ${label} "${value}": expected one of ${values.join(', ')}`);
    }
    return value as T;
  };

export function registerSuite(program: Command, { io, adapters }: CliContext): void {
  const suite = program.command('suite').description('Draft, review and save task suites');
  const repoOption = ['-C, --repo <path>', 'repository', io.cwd] as const;

  suite
    .command('draft')
    .description('Pick a balanced set of verified candidates into .doki/draft.json')
    .option(...repoOption)
    .option('--size <n>', 'number of tasks', parsePositive, 20)
    .option('--replace', 'discard the existing draft and its edits')
    .action(async (opts: { repo: string; size: number; replace?: boolean }) => {
      const doki = createDoki({ repo: opts.repo, adapters });
      const { draft, review, available } = await doki.draftSuite({ size: opts.size, replace: opts.replace ?? false });
      io.out(`Drafted ${draft.entries.length} of ${available} verified candidates into ${draftPath(doki.repo)}`);
      io.out('');
      printReview(io, review);
      io.out('Rewrite each "prompt" the way you would brief an agent, then run: doki suite review');
    });

  suite
    .command('add')
    .description('Add a hand-picked task to the draft')
    .option(...repoOption)
    .requiredOption('--commit <sha>', 'reference commit; the task starts from its parent')
    .requiredOption('--prompt <text>', 'instruction for the agent; must not give the answer away')
    .requiredOption('--test <file...>', 'acceptance test files from the reference commit')
    .option('--test-command <cmd>', 'shell command that runs the tests; {files} expands to the test files (default: doki.config)')
    .option('--type <type>', `task type: ${TASK_TYPES.join(', ')}`, choice(TASK_TYPES, 'type'))
    .option('--difficulty <level>', `difficulty: ${DIFFICULTIES.join(', ')}`, choice(DIFFICULTIES, 'difficulty'))
    .option('--module <name>', 'code area, e.g. src/auth')
    .option('--id <id>', 'task id (default: derived from the commit message)')
    .action(
      async (opts: {
        repo: string;
        commit: string;
        prompt: string;
        test: string[];
        testCommand?: string;
        type?: TaskType;
        difficulty?: Difficulty;
        module?: string;
        id?: string;
      }) => {
        const doki = createDoki({ repo: opts.repo, adapters });
        const project = (await doki.projectConfig())?.config;
        const tests: TestCommands = opts.testCommand
          ? { testCommand: opts.testCommand }
          : {
              ...(project?.testCommand ? { testCommand: project.testCommand } : {}),
              ...(project?.testCommands ? { testCommands: project.testCommands } : {}),
            };
        if (!hasTestCommand(tests)) program.error('error: needs --test-command, or testCommand / testCommands in doki.config.ts', { exitCode: 2 });
        const resolved = resolveTestCommand(tests, opts.test);
        if (!resolved.ok) program.error(`error: no test command matches ${resolved.unmatched.join(', ')}`, { exitCode: 2 });
        const { entry, review } = await doki.addTask({
          commit: opts.commit,
          prompt: opts.prompt,
          testFiles: opts.test,
          testCommand: resolved.command,
          ...(opts.type ? { type: opts.type } : {}),
          ...(opts.difficulty ? { difficulty: opts.difficulty } : {}),
          ...(opts.module ? { module: opts.module } : {}),
          ...(opts.id ? { id: opts.id } : {}),
          ...(project?.testSupport ? { testSupport: project.testSupport } : {}),
        });
        io.out(`Added ${entry.task.id} to the draft`);
        const item = review.items.find((i) => i.id === entry.task.id);
        for (const w of item?.warnings ?? []) {
          io.out(`  ! prompt ${w.message}`);
          if (w.excerpt) io.out(`    > ${w.excerpt}`);
        }
      },
    );

  suite
    .command('review')
    .description('Check the draft for errors and prompts that leak the answer')
    .option(...repoOption)
    .option('--json', 'print the review as JSON')
    .action(async (opts: { repo: string; json?: boolean }) => {
      const doki = createDoki({ repo: opts.repo, adapters });
      const review = await doki.reviewDraft();
      if (opts.json) io.out(JSON.stringify(review, null, 2));
      else printReview(io, review);
      if (!review.ok) program.error('doki: the draft has errors', { exitCode: 1 });
    });

  suite
    .command('save <name>')
    .description('Fix the draft as the next version of suite <name>')
    .option(...repoOption)
    .option('--force', 'save even if some prompts may leak the answer')
    .action(async (name: string, opts: { repo: string; force?: boolean }) => {
      const doki = createDoki({ repo: opts.repo, adapters });
      try {
        const { suite: saved, changed } = await doki.saveSuite(name, { force: opts.force ?? false });
        io.out(
          changed
            ? `Saved ${saved.name}@v${saved.version} (${saved.tasks.length} tasks)`
            : `${saved.name}@v${saved.version} already has these tasks; nothing saved`,
        );
      } catch (error) {
        if (error instanceof DraftRejectedError) {
          printReview(io, error.review);
          program.error(`doki: ${error.message}`, { exitCode: 1 });
        }
        throw error;
      }
    });

  suite
    .command('list')
    .description('List saved suites (latest version of each)')
    .option(...repoOption)
    .action(async (opts: { repo: string }) => {
      const suites = createDoki({ repo: opts.repo, adapters }).listSuites();
      if (suites.length === 0) io.out('No suites yet; run doki suite draft, then doki suite save <name>');
      for (const s of suites) io.out(`${`${s.name}@v${s.version}`.padEnd(24)} ${String(s.taskCount).padStart(3)} tasks  ${formatTime(s.createdAt)}`);
    });
}
