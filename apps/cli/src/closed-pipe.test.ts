import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ignoreClosedPipe } from './closed-pipe.ts';

describe('ignoreClosedPipe', () => {
  it('ignores a closed pipe, every time, but no other write error', () => {
    const stream = new EventEmitter();
    ignoreClosedPipe(stream);
    const closed = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    expect(() => stream.emit('error', closed)).not.toThrow();
    expect(() => stream.emit('error', closed)).not.toThrow();
    const full = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    expect(() => stream.emit('error', full)).toThrow('no space left');
  });
});
