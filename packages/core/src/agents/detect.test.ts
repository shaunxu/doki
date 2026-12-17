import { describe, expect, it } from 'vitest';
import { fakeAdapter } from '@doki/testkit';
import { detectAgent } from './detect.ts';

describe('detectAgent', () => {
  it('reports the version line, cleaned up by the adapter when it can', async () => {
    const plain = await detectAgent(fakeAdapter());
    expect(plain).toEqual({ id: 'fake', displayName: 'Fake Agent', installed: true, version: process.version });
    const cleaned = await detectAgent(fakeAdapter({ parseVersion: (out) => out.replace(/^v/, '') }));
    expect(cleaned.version).toBe(process.version.slice(1));
  });

  it('reports a missing binary as not installed', async () => {
    expect(await detectAgent(fakeAdapter({ binary: 'definitely-not-a-doki-host' }))).toEqual({
      id: 'fake',
      displayName: 'Fake Agent',
      installed: false,
    });
  });
});
