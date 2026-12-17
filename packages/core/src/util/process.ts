import { spawn } from 'node:child_process';

export interface ShellResult {
  /** null when the process was killed (timeout or abort). */
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** Combined stdout and stderr, truncated from the front to `maxOutput` characters. */
  output: string;
}

export interface ShellOptions {
  cwd: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Characters of output to keep (the tail). Default 64 KiB. */
  maxOutput?: number;
}

/**
 * Runs a user-supplied shell command (test or setup command from configuration).
 * The command runs in its own process group so a timeout kills everything it started.
 */
export function runShell(command: string, options: ShellOptions): Promise<ShellResult> {
  const max = options.maxOutput ?? 64 * 1024;
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', command], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let timedOut = false;
    const append = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 2 * max) output = output.slice(-max);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const killGroup = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            timedOut = true;
            killGroup();
          }, options.timeoutMs)
        : undefined;
    const onAbort = () => killGroup();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: timedOut || options.signal?.aborted ? null : code,
        timedOut,
        durationMs: Math.round(performance.now() - started),
        output: output.length > max ? output.slice(-max) : output,
      });
    });
  });
}

/** Quotes one argument for POSIX sh. */
export function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_./=:@%+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Fills `{files}` in a test command with the quoted test file paths. */
export function fillTestCommand(command: string, testFiles: readonly string[]): string {
  return command.replaceAll('{files}', testFiles.map(shellQuote).join(' '));
}
