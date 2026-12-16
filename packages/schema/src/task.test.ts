import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, TASK_TYPES, isTaskType } from './index.ts';

describe('schema', () => {
  it('exposes a schema version', () => {
    expect(SCHEMA_VERSION).toBe(1);
  });

  it('recognises task types', () => {
    for (const type of TASK_TYPES) expect(isTaskType(type)).toBe(true);
    expect(isTaskType('unknown')).toBe(false);
    expect(isTaskType(42)).toBe(false);
  });
});
