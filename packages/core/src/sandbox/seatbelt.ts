import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import type { Sandbox, SandboxSpec } from './sandbox.ts';

const execFileAsync = promisify(execFile);

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/**
 * What every program may read: the system, command line tools, Xcode's developer directory link, time zones,
 * DNS settings and the usual package manager prefixes. Seatbelt matches real paths, so `/etc` is `/private/etc`.
 */
export const SEATBELT_SYSTEM_PATHS = [
  '/System',
  '/usr',
  '/bin',
  '/sbin',
  '/Library',
  '/private/etc',
  '/private/var/db/timezone',
  '/private/var/db/xcode_select_link',
  '/private/var/select',
  '/private/var/run/resolv.conf',
  '/opt/homebrew',
  '/opt/local',
  '/nix',
];

/** Per-user caches of the command line tools under `/var/folders/<xx>/<yy>/` (T: temporary, C: cache). */
const DEVELOPER_TOOL_CACHES = [
  '^/private/var/folders/[^/]+/[^/]+/T/xcrun_db',
  '^/private/var/folders/[^/]+/[^/]+/T/TemporaryItems/NSIRD_xcodebuild_',
  '^/private/var/folders/[^/]+/[^/]+/C/com\\.apple\\.DeveloperTools/',
];

const covers = (dir: string, path: string) => path === dir || path.startsWith(`${dir}/`);
const quote = (value: string) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** A path as given and as resolved: `/var/folders/…` on macOS is really `/private/var/folders/…`. */
const withRealPaths = (paths: readonly string[]) => [...new Set(paths.flatMap((path) => [path, realOrSelf(path)]))];
const subpaths = (paths: readonly string[]) => withRealPaths(paths).map((path) => `(subpath ${quote(path)})`).join(' ');

/**
 * The seatbelt profile for one run. Everything is denied unless allowed: starting programs and the system
 * services they need, the network for model calls, reading file metadata (so paths resolve), reading the system
 * and the toolchain, and reading and writing only the working copy, the private home, the run's own temporary
 * directory and `/dev`.
 */
export function seatbeltProfile(spec: Pick<SandboxSpec, 'checkout' | 'home' | 'tmp' | 'readOnly'>): string {
  const toolchain = spec.readOnly.filter((path) => !SEATBELT_SYSTEM_PATHS.some((dir) => covers(dir, path)));
  const writable = [spec.checkout, spec.home.source, spec.tmp];
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork)',
    '(allow process-info* (target same-sandbox))',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    '(allow ipc-posix* ipc-sysv*)',
    '(allow iokit-open)',
    '(allow user-preference-read)',
    '(allow pseudo-tty)',
    '(allow file-ioctl)',
    '(allow network* system-socket)',
    // Programs list `/` while starting (dyld) and map libraries from the readable paths below.
    '(allow file-read-metadata)',
    '(allow file-read* (literal "/"))',
    '(allow file-map-executable)',
    `(allow file-read* ${subpaths(SEATBELT_SYSTEM_PATHS)} (regex #"^/Applications/Xcode[^/]*\\.app(/|$)")${toolchain.length > 0 ? ` ${subpaths(toolchain)}` : ''})`,
    `(allow file-read* file-write* (subpath "/dev") ${subpaths(writable)})`,
    // The command line tools (`/usr/bin/git` goes through xcrun) cache SDK lookups in the user's system
    // temporary and cache directories, whatever TMPDIR says; these caches hold no user data.
    `(allow file-read* file-write* ${DEVELOPER_TOOL_CACHES.map((re) => `(regex #"${re}")`).join(' ')})`,
    '',
  ].join('\n');
}

const NESTED_HINT = 'sandbox-exec cannot start inside another sandbox: run doki from a normal terminal, or run with --sandbox none';

/**
 * macOS: seatbelt through `sandbox-exec`, built into the system. It cannot remap paths, so the agent works in the
 * real working copy and its home is the private home's real path; denied paths still exist (reading them fails)
 * and other processes stay visible.
 */
export const seatbeltSandbox: Sandbox = {
  kind: 'seatbelt',
  autoOn: ['darwin'],
  async check() {
    if (process.platform !== 'darwin') return { available: false, reason: 'seatbelt only runs on macOS' };
    try {
      await access(SANDBOX_EXEC);
    } catch {
      return { available: false, reason: `${SANDBOX_EXEC} is missing` };
    }
    const dir = tmpdir();
    const profile = seatbeltProfile({ checkout: dir, home: { source: dir, target: dir }, tmp: dir, readOnly: [] });
    try {
      await execFileAsync(SANDBOX_EXEC, ['-p', profile, '/usr/bin/true'], { timeout: 10_000 });
      return { available: true };
    } catch (error) {
      const { stderr, message } = error as { stderr?: string; message: string };
      const detail = (stderr?.trim() || message).split('\n')[0];
      return { available: false, reason: `sandbox-exec cannot apply a profile (${detail})`, hint: NESTED_HINT };
    }
  },
  workdir: (checkout) => checkout,
  homePath: (privateHome) => privateHome,
  wrap: (command, spec) => ({
    command: SANDBOX_EXEC,
    args: ['-p', seatbeltProfile(spec), command.command, ...command.args],
    cwd: spec.checkout,
    env: { ...spec.env, TMPDIR: spec.tmp },
  }),
};
