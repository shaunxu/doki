import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findExecutable, toolchainPaths } from './toolchain.ts';

describe('toolchain', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'doki-tools-')));
    await mkdir(join(dir, 'bin'));
    await mkdir(join(dir, 'versions'));
    await writeFile(join(dir, 'versions', 'host-1.0'), '#!/bin/sh\n', { mode: 0o755 });
    await symlink(join(dir, 'versions', 'host-1.0'), join(dir, 'bin', 'host'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('finds an executable on PATH behind its symlink', async () => {
    const path = ['relative/bin', join(dir, 'missing'), join(dir, 'bin')].join(delimiter);
    expect(await findExecutable('host', path)).toBe(join(dir, 'versions', 'host-1.0'));
    expect(await findExecutable('nope', path)).toBeUndefined();
  });

  it('never exposes the home directory or anything above it', async () => {
    const path = [dir, dirname(dir), '/', join(dir, 'bin')].join(delimiter);
    const paths = await toolchainPaths({ path, binary: 'host', home: dir });
    expect(paths).not.toContain(dir);
    expect(paths).not.toContain(dirname(dir));
    expect(paths).not.toContain('/');
    expect(paths).toContain(join(dir, 'bin'));
    // node installed straight into the home directory (~/bin/node) must not expose all of it either.
    const nodeRoot = dirname(dirname(await realpath(process.execPath)));
    expect(await toolchainPaths({ path: '', binary: 'host', home: nodeRoot })).not.toContain(nodeRoot);
  });

  it('exposes PATH, the host binary, node and corepack downloads', async () => {
    await mkdir(join(dir, '.cache', 'node', 'corepack'), { recursive: true });
    const paths = await toolchainPaths({ path: [join(dir, 'bin'), join(dir, 'missing')].join(delimiter), binary: 'host', home: dir });
    expect(paths).toEqual([
      join(dir, 'bin'),
      join(dir, 'versions', 'host-1.0'),
      dirname(dirname(await realpath(process.execPath))),
      join(dir, '.cache', 'node', 'corepack'),
    ]);
  });
});
