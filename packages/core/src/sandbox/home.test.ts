import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { preparePrivateHome } from './home.ts';

describe('preparePrivateHome', () => {
  let userHome: string;
  beforeEach(async () => {
    userHome = await mkdtemp(join(tmpdir(), 'doki-userhome-'));
  });
  afterEach(() => rm(userHome, { recursive: true, force: true }));

  const put = async (path: string, content: string) => {
    await mkdir(dirname(join(userHome, path)), { recursive: true });
    await writeFile(join(userHome, path), content);
  };

  it('copies only the declared files, filtered, and skips missing ones', async () => {
    await put('.tool/login.json', '{"token":"t"}');
    await put('.tool.json', JSON.stringify({ account: 'me', projects: { '/home/user/project': {} } }));
    await put('.tool/broken.json', 'not json');
    await put('.ssh/id_ed25519', 'private key');
    const home = await preparePrivateHome(
      {
        homeFiles: [
          { path: '.tool/login.json' },
          { path: '.tool.json', keepKeys: ['account'] },
          { path: '.tool/broken.json', keepKeys: ['account'] },
          { path: '.tool/missing.json' },
        ],
      },
      userHome,
    );
    try {
      expect(home.copied).toEqual(['.tool/login.json', '.tool.json']);
      expect(await readFile(join(home.dir, '.tool/login.json'), 'utf8')).toBe('{"token":"t"}');
      expect(JSON.parse(await readFile(join(home.dir, '.tool.json'), 'utf8'))).toEqual({ account: 'me' });
      expect(existsSync(join(home.dir, '.tool/broken.json'))).toBe(false);
      expect(existsSync(join(home.dir, '.ssh'))).toBe(false);
      // A temporary directory of its own, outside the home.
      expect(readdirSync(home.tmp)).toEqual([]);
      expect(home.tmp.startsWith(home.dir)).toBe(false);
    } finally {
      await home.finish();
    }
    expect(existsSync(home.dir)).toBe(false);
    expect(existsSync(home.tmp)).toBe(false);
  });

  it('keeps the rows of the declared tables of a database and empties the rest', async () => {
    const path = join(userHome, '.local/share/tool/tool.db');
    await mkdir(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE credential (value TEXT); CREATE TABLE session (text TEXT);");
    db.exec("INSERT INTO credential VALUES ('key'); INSERT INTO session VALUES ('git show 8b6644f');");
    // Left open: the rows are still in the write-ahead log, as with a host that is running.
    const home = await preparePrivateHome({ homeFiles: [{ path: '.local/share/tool/tool.db', keepTables: ['credential'] }] }, userHome);
    db.close();
    try {
      const copy = new DatabaseSync(join(home.dir, '.local/share/tool/tool.db'), { readOnly: true });
      expect(copy.prepare('SELECT value FROM credential').all()).toEqual([{ value: 'key' }]);
      expect(copy.prepare('SELECT count(*) AS n FROM session').get()).toEqual({ n: 0 });
      copy.close();
      const bytes = await readFile(join(home.dir, '.local/share/tool/tool.db'));
      expect(bytes.includes('8b6644f')).toBe(false);
    } finally {
      await home.finish();
    }
  });

  it('copies refreshed logins back unless the user changed theirs meanwhile', async () => {
    await put('.tool/login.json', 'old');
    const home = await preparePrivateHome({ homeFiles: [{ path: '.tool/login.json', writeBack: true }] }, userHome);
    await writeFile(join(home.dir, '.tool/login.json'), 'refreshed');
    await home.finish();
    expect(await readFile(join(userHome, '.tool/login.json'), 'utf8')).toBe('refreshed');

    const again = await preparePrivateHome({ homeFiles: [{ path: '.tool/login.json', writeBack: true }] }, userHome);
    await writeFile(join(again.dir, '.tool/login.json'), 'from the sandbox');
    await put('.tool/login.json', 'user logged in again');
    await again.finish();
    expect(await readFile(join(userHome, '.tool/login.json'), 'utf8')).toBe('user logged in again');
  });

  it('only takes paths inside the home directory', async () => {
    await expect(preparePrivateHome({ homeFiles: [{ path: '../etc/passwd' }] }, userHome)).rejects.toThrow('must be relative');
    await expect(preparePrivateHome({ homeFiles: [{ path: '/etc/passwd' }] }, userHome)).rejects.toThrow('must be relative');
  });
});
