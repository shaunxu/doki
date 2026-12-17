import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CANDIDATES_FILE, DRAFT_FILE, dokiDir } from '../ledger/paths.ts';
import type { CandidateStore, Draft } from './draft.ts';

async function readJson(path: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`cannot read ${path}: ${(error as Error).message}`);
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export const candidatesPath = (repo: string) => join(dokiDir(repo), CANDIDATES_FILE);
export const draftPath = (repo: string) => join(dokiDir(repo), DRAFT_FILE);

export async function loadCandidates(repo: string): Promise<CandidateStore | undefined> {
  return (await readJson(candidatesPath(repo))) as CandidateStore | undefined;
}

export function saveCandidates(repo: string, store: CandidateStore): Promise<void> {
  return writeJson(candidatesPath(repo), store);
}

/** The draft as found on disk; it may have been hand-edited, so it is `unknown` until reviewed. */
export function loadDraft(repo: string): Promise<unknown | undefined> {
  return readJson(draftPath(repo));
}

export function saveDraft(repo: string, draft: Draft): Promise<void> {
  return writeJson(draftPath(repo), draft);
}
