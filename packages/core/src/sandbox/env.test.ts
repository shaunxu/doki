import { describe, expect, it } from 'vitest';
import { matchesPattern, sandboxEnvironment } from './env.ts';

describe('matchesPattern', () => {
  it('treats * as any run of characters and everything else literally', () => {
    expect(matchesPattern('ANTHROPIC_API_KEY', 'ANTHROPIC_*')).toBe(true);
    expect(matchesPattern('OPENAI_API_KEY', '*_API_KEY')).toBe(true);
    expect(matchesPattern('LC_ALL', 'LC_*')).toBe(true);
    expect(matchesPattern('PATH', 'PATH')).toBe(true);
    expect(matchesPattern('XPATH', 'PATH')).toBe(false);
    expect(matchesPattern('A.B', 'A.B')).toBe(true);
    expect(matchesPattern('AXB', 'A.B')).toBe(false);
  });
});

describe('sandboxEnvironment', () => {
  const repo = '/home/user/project';
  const options = { repo, checkout: '/tmp/doki-run-x', workdir: '/work', home: '/home/user' };

  it('keeps the base variables and the ones the host asks for, nothing else', async () => {
    const env = await sandboxEnvironment(
      {
        PATH: '/usr/bin',
        LANG: 'C.UTF-8',
        LC_ALL: 'C',
        HTTPS_PROXY: 'http://proxy:8080',
        ANTHROPIC_API_KEY: 'sk-test',
        GH_TOKEN: 'ghp_secret',
        AWS_SECRET_ACCESS_KEY: 'aws',
        HOME: '/home/user',
        TMPDIR: '/tmp/somewhere',
      },
      { ...options, allow: ['ANTHROPIC_*'] },
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      LANG: 'C.UTF-8',
      LC_ALL: 'C',
      HTTPS_PROXY: 'http://proxy:8080',
      ANTHROPIC_API_KEY: 'sk-test',
      HOME: '/home/user',
      PWD: '/work',
    });
  });

  it('still drops anything naming the source repository', async () => {
    const env = await sandboxEnvironment({ PATH: `${repo}/node_modules/.bin:/usr/bin`, LANG: `${repo}` }, options);
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/user', PWD: '/work' });
  });
});
