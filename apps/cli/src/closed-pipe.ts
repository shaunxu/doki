import type { EventEmitter } from 'node:events';

/**
 * Lets a command finish when the reader of its output goes away, as in `doki report | head -1`: the rest of the
 * output is dropped, while the work and the exit code stay those of the command. Without a listener Node would crash
 * with exit code 1, which for `doki regress` means "does not meet the rules". Other write errors still crash.
 */
export function ignoreClosedPipe(stream: EventEmitter): void {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
}
