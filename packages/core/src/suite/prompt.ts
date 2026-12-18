import type { Task } from '@doki/schema';

const TRAILER = /^[A-Za-z-]+: .+$/;

const FENCES: [RegExp, string][] = [
  [/\.(ts|tsx|mts|cts)$/, 'ts'],
  [/\.(js|jsx|mjs|cjs)$/, 'js'],
  [/\.pyi?$/, 'python'],
  [/\.go$/, 'go'],
  [/\.rs$/, 'rust'],
];

/**
 * What the agent is told: the prompt, followed by the interface the acceptance tests use (if any).
 * The interface is kept apart from the prompt so the leak checks only judge the user's wording.
 */
export function taskPrompt(task: Pick<Task, 'prompt' | 'interface'>): string {
  if (!task.interface || task.interface.length === 0) return task.prompt;
  const sections = task.interface.map((file) => {
    const fence = FENCES.find(([re]) => re.test(file.path))?.[1] ?? '';
    return `${file.path}${file.newFile ? ' (new file)' : ''}\n\n\`\`\`${fence}\n${file.declarations.join('\n\n')}\n\`\`\``;
  });
  return [
    task.prompt.trimEnd(),
    '',
    '## Interface',
    '',
    'Acceptance tests will check your work. They use the declarations below, so implement them at these paths with these names and signatures; the implementation is up to you.',
    '',
    sections.join('\n\n'),
    '',
  ].join('\n');
}
const LINE_REFERENCE = /\b(line|lines|ln\.?)\s*\d+|\bL\d+\b|\.[a-z0-9]{1,5}:\d+\b/i;

export const PROMPT_WARNINGS = ['mentions-file', 'mentions-line', 'too-short', 'unedited-draft'] as const;
export type PromptWarningCode = (typeof PROMPT_WARNINGS)[number];

export interface PromptWarning {
  code: PromptWarningCode;
  message: string;
  /** The prompt line that triggered the warning, so it can be found in a long prompt. */
  excerpt?: string;
}

/** Warnings that hint the prompt gives the answer away; `suite save` refuses them without --force. */
export const LEAK_WARNINGS: readonly PromptWarningCode[] = ['mentions-file', 'mentions-line'];

/** Section headings whose text explains why a change was needed; every other section is dropped from drafts. */
const MOTIVATION_HEADING =
  /(背景|动机|问题|原因|需求|现象|why|motivation|problem|background|context|user story|description|issue description|bug)/i;
const HEADING = /^#{1,6}\s+(.*)$/;
/** Lines that only describe process, never the task: issue links, checklists, bot footers. */
const NOISE = [/^(refs|closes|fixes|resolves|related to|see)\s+#\d+/i, /^[-*]\s*\[[ xX]\]/, /generated with \[?claude code/i, /^🤖/];

/** Lines of `text` outside fenced code blocks. */
function withoutCodeBlocks(lines: readonly string[]): string[] {
  const kept: string[] = [];
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) kept.push(line);
  }
  return kept;
}

const namesFile = (line: string, changedFiles: readonly string[]) => mentionedFiles(line, changedFiles).length > 0;

/**
 * A first draft of the task prompt from the commit message (no model involved). The user is expected to rewrite it.
 *
 * Commit bodies of squash merges are often whole PR descriptions that spell out the implementation,
 * so only the parts that explain the need are kept: text before the first heading and sections whose
 * heading reads like background or motivation. Code blocks, checklists, issue links, trailers and
 * lines naming changed files are dropped too.
 */
export function draftPrompt(subject: string, body: string, changedFiles: readonly string[] = []): string {
  const title = subject
    .replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '')
    .replace(/\s*\(#\d+\)\s*$/, '')
    .trim();
  const sentence = title ? title[0]!.toUpperCase() + title.slice(1) : '';
  const kept: string[] = [];
  let keepSection = true;
  for (const line of withoutCodeBlocks(body.split('\n'))) {
    const heading = HEADING.exec(line.trim());
    if (heading) {
      keepSection = MOTIVATION_HEADING.test(heading[1]!);
      continue;
    }
    const text = line.trim();
    if (!keepSection || TRAILER.test(text) || NOISE.some((re) => re.test(text)) || namesFile(text, changedFiles)) continue;
    kept.push(line);
  }
  const details = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const head = /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
  return details ? `${head}\n\n${details}` : head;
}

/** Changed files that `text` names by path, or by file name when the name has an extension. */
function mentionedFiles(text: string, changedFiles: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return changedFiles.filter((path) => {
    const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    return lower.includes(path.toLowerCase()) || (base.includes('.') && lower.includes(base));
  });
}

/** The first line of `prompt` matching `test`, trimmed for display. */
function excerpt(prompt: string, test: (line: string) => boolean): string | undefined {
  const line = prompt.split('\n').find(test)?.trim();
  if (line === undefined) return undefined;
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

/** Basic checks that a prompt does not leak the answer, given the files the reference commit changed. */
export function checkPrompt(prompt: string, changedFiles: readonly string[], draft?: string): PromptWarning[] {
  const warnings: PromptWarning[] = [];
  const mentioned = mentionedFiles(prompt, changedFiles);
  if (mentioned.length > 0) {
    const hit = excerpt(prompt, (line) => mentionedFiles(line, mentioned).length > 0);
    warnings.push({ code: 'mentions-file', message: `names changed file(s): ${mentioned.join(', ')}`, ...(hit ? { excerpt: hit } : {}) });
  }
  if (LINE_REFERENCE.test(prompt)) {
    const hit = excerpt(prompt, (line) => LINE_REFERENCE.test(line));
    warnings.push({ code: 'mentions-line', message: 'refers to a line number', ...(hit ? { excerpt: hit } : {}) });
  }
  if (prompt.trim().length < 20) warnings.push({ code: 'too-short', message: 'is too short to describe the task' });
  if (draft !== undefined && prompt.trim() === draft.trim()) {
    warnings.push({ code: 'unedited-draft', message: 'is still the generated draft; rewrite it the way you would brief an agent' });
  }
  return warnings;
}
