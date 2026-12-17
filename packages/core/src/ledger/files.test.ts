import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempDir, type TempDir } from '@doki/testkit';
import { createRecord, readRecord, writeRecord } from './files.ts';

const accept = (value: unknown) => ({ ok: true as const, value });

describe('ledger files', () => {
  let dir: TempDir;
  afterEach(async () => dir?.cleanup());

  it('writes atomically and leaves no temp files', async () => {
    dir = await createTempDir();
    const path = join(dir.path, 'a', 'b.json');
    writeRecord(path, { n: 1 });
    writeRecord(path, { n: 2 });
    expect(readRecord(path, accept, dir.path)).toEqual({ n: 2 });
    expect(readdirSync(join(dir.path, 'a'))).toEqual(['b.json']);
  });

  it('never overwrites an existing record when creating', async () => {
    dir = await createTempDir();
    const path = join(dir.path, 'x.json');
    expect(createRecord(path, { n: 1 })).toBe(true);
    expect(createRecord(path, { n: 2 })).toBe(false);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ schemaVersion: 1, n: 1 });
    expect(readdirSync(dir.path)).toEqual(['x.json']);
  });

  it('returns undefined for a missing file', async () => {
    dir = await createTempDir();
    expect(readRecord(join(dir.path, 'nope.json'), accept, dir.path)).toBeUndefined();
  });
});
