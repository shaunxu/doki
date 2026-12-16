#!/usr/bin/env node
// Branch naming: <type>/<kebab-case-description>, e.g. feat/mine-command.
// Types are the same as commitlint's (see commitlint.config.js).
//
//   node scripts/check-branch.js [name]   check a name (default: current branch)
//   node scripts/check-branch.js --pre-push   git pre-push hook mode (reads refs on stdin)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { TYPES } from '../commitlint.config.js';

export const PROTECTED_BRANCHES = ['main'];
export const BOT_PREFIXES = ['dependabot/', 'renovate/'];
export const BRANCH_PATTERN = new RegExp(`^(${TYPES.join('|')})/[a-z0-9]+(?:[.-][a-z0-9]+)*$`);

/** Returns an error message, or undefined when the name is valid. */
export function checkBranchName(name) {
  if (PROTECTED_BRANCHES.includes(name)) return undefined;
  if (BOT_PREFIXES.some((p) => name.startsWith(p))) return undefined;
  if (BRANCH_PATTERN.test(name)) return undefined;
  return [
    `Invalid branch name "${name}".`,
    'Expected <type>/<kebab-case-description>, e.g. feat/mine-command or fix/verify-timeout.',
    `Types: ${TYPES.join(', ')}`,
  ].join('\n');
}

/** Checks the refs git passes to a pre-push hook: "<local ref> <local sha> <remote ref> <remote sha>" per line. */
export function checkPushedRefs(stdin) {
  const errors = [];
  for (const line of stdin.split('\n').filter(Boolean)) {
    const remoteRef = line.split(' ')[2] ?? '';
    if (!remoteRef.startsWith('refs/heads/')) continue;
    const branch = remoteRef.slice('refs/heads/'.length);
    if (PROTECTED_BRANCHES.includes(branch)) {
      errors.push(`Direct pushes to "${branch}" are not allowed. Push a branch and open a pull request.`);
      continue;
    }
    const error = checkBranchName(branch);
    if (error) errors.push(error);
  }
  return errors;
}

function main(argv) {
  const errors = argv[0] === '--pre-push'
    ? checkPushedRefs(readFileSync(0, 'utf8'))
    : [checkBranchName(argv[0] ?? execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim())].filter(Boolean);
  for (const e of errors) console.error(e);
  process.exitCode = errors.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
