import { describe, expect, it } from 'vitest';
import { canonicalJson, hashConfig, sha256Hex } from './hash.ts';

describe('hash', () => {
  it('serialises objects independent of key order and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: undefined } })).toBe('{"a":{"d":[2,{"x":2,"y":1}]},"b":1}');
  });

  it('hashes configs by content', () => {
    const a = hashConfig({ id: 'a', adapter: 'claude-code', params: { x: 1, y: 2 } });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hashConfig({ params: { y: 2, x: 1 }, adapter: 'claude-code', id: 'a' })).toBe(a);
    expect(hashConfig({ id: 'a', adapter: 'claude-code', params: { x: 1, y: 3 } })).not.toBe(a);
  });

  it('computes sha256', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});
