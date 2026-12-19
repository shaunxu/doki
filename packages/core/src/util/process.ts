import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';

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
  /** Variables added on top of the base environment. */
  env?: Record<string, string>;
  /** The environment to start from. Default `process.env`. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
  /** Characters of output to keep (the tail). Default 64 KiB. */
  maxOutput?: number;
  /** Also write the complete output to this file. */
  outputFile?: string;
}

/**
 * Runs a user-supplied shell command (test or setup command from configuration).
 * The command runs in its own process group so a timeout kills everything it started.
 */
export function runShell(command: string, options: ShellOptions): Promise<ShellResult> {
  return runCommand('sh', ['-c', command], options);
}

/**
 * Runs an executable with an argument array (no shell), in its own process group,
 * with the same timeout, abort and output handling as `runShell`.
 */
export function runCommand(command: string, args: readonly string[], options: ShellOptions): Promise<ShellResult> {
  const max = options.maxOutput ?? 64 * 1024;
  const started = performance.now();
  const file = options.outputFile ? createWriteStream(options.outputFile) : undefined;
  const closeFile = () => new Promise<void>((done) => (file ? file.end(done) : done()));
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: { ...(options.baseEnv ?? process.env), ...options.env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let timedOut = false;
    const append = (chunk: Buffer) => {
      file?.write(chunk);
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
      void closeFile().then(() => reject(error));
    });
    child.on('close', async (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      await closeFile();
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
