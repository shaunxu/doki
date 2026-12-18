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
}

/** Warnings that hint the prompt gives the answer away; `suite save` refuses them without --force. */
export const LEAK_WARNINGS: readonly PromptWarningCode[] = ['mentions-file', 'mentions-line'];

/**
 * A first draft of the task prompt from the commit message (no model involved).
 * Strips the conventional-commit prefix, PR numbers and trailers; the user is expected to rewrite it.
 */
export function draftPrompt(subject: string, body: string): string {
  const title = subject
    .replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '')
    .replace(/\s*\(#\d+\)\s*$/, '')
    .trim();
  const sentence = title ? title[0]!.toUpperCase() + title.slice(1) : '';
  const details = body
    .split('\n')
    .filter((line) => !TRAILER.test(line.trim()))
    .join('\n')
    .trim();
  const head = /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
  return details ? `${head}\n\n${details}` : head;
}

/** Basic checks that a prompt does not leak the answer, given the files the reference commit changed. */
export function checkPrompt(prompt: string, changedFiles: readonly string[], draft?: string): PromptWarning[] {
  const warnings: PromptWarning[] = [];
  const lower = prompt.toLowerCase();
  const mentioned = changedFiles.filter((path) => {
    const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    return lower.includes(path.toLowerCase()) || (base.includes('.') && lower.includes(base));
  });
  if (mentioned.length > 0) {
    warnings.push({ code: 'mentions-file', message: `names changed file(s): ${mentioned.join(', ')}` });
  }
  if (LINE_REFERENCE.test(prompt)) warnings.push({ code: 'mentions-line', message: 'refers to a line number' });
  if (prompt.trim().length < 20) warnings.push({ code: 'too-short', message: 'is too short to describe the task' });
  if (draft !== undefined && prompt.trim() === draft.trim()) {
    warnings.push({ code: 'unedited-draft', message: 'is still the generated draft; rewrite it the way you would brief an agent' });
  }
  return warnings;
}
