import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';

export interface ShellResult {
  /** null when the process was killed (timeout, abort or `stopWhen`). */
  exitCode: number | null;
  timedOut: boolean;
  /** `stopWhen` matched and the process was still running after the grace period, so it was killed. */
  stopped: boolean;
  /** Milliseconds from the start until the line that matched `stopWhen`; absent when none matched. */
  doneAtMs?: number;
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
  /**
   * Called with each complete output line. Once it returns true the process has done its work: it gets
   * `stopGraceMs` to exit on its own, then its process group is killed.
   */
  stopWhen?: (line: string) => boolean;
  /** Default 10 seconds. */
  stopGraceMs?: number;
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
    let stopped = false;
    let doneAtMs: number | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const killGroup = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const pending = { stdout: '', stderr: '' };
    const watchLines = (stream: 'stdout' | 'stderr', text: string) => {
      const stopWhen = options.stopWhen;
      if (!stopWhen || doneAtMs !== undefined) return;
      const lines = (pending[stream] + text).split('\n');
      pending[stream] = lines.pop() ?? '';
      // A line without a newline can grow without bound; past the output limit it cannot be a signal worth keeping.
      if (pending[stream].length > max) pending[stream] = '';
      if (!lines.some((line) => stopWhen(line))) return;
      doneAtMs = Math.round(performance.now() - started);
      graceTimer = setTimeout(() => {
        stopped = true;
        killGroup();
      }, options.stopGraceMs ?? 10_000);
    };
    const append = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
      file?.write(chunk);
      const text = chunk.toString();
      output += text;
      if (output.length > 2 * max) output = output.slice(-max);
      watchLines(stream, text);
    };
    child.stdout.on('data', append('stdout'));
    child.stderr.on('data', append('stderr'));

    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            // Done before the limit: only the grace period ran over.
            if (doneAtMs !== undefined) stopped = true;
            else timedOut = true;
            killGroup();
          }, options.timeoutMs)
        : undefined;
    const onAbort = () => killGroup();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(graceTimer);
      options.signal?.removeEventListener('abort', onAbort);
      void closeFile().then(() => reject(error));
    });
    child.on('close', async (code) => {
      clearTimeout(timer);
      clearTimeout(graceTimer);
      options.signal?.removeEventListener('abort', onAbort);
      await closeFile();
      resolve({
        exitCode: timedOut || stopped || options.signal?.aborted ? null : code,
        timedOut,
        stopped,
        ...(doneAtMs !== undefined ? { doneAtMs } : {}),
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
