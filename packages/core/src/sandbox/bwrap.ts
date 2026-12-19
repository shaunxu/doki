import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Sandbox, SandboxCommand, SandboxSpec } from './sandbox.ts';
import { findExecutable } from './toolchain.ts';

const execFileAsync = promisify(execFile);

/** Where the working copy appears inside, so no path of this machine (`/tmp/doki-run-…`) shows. */
export const BWRAP_WORKDIR = '/work';

/** System directories every program needs, exposed read-only. `/run/systemd/resolve` keeps DNS working on systemd hosts. */
const SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/run/systemd/resolve'];

const isSystemPath = (path: string) => SYSTEM_DIRS.some((dir) => path === dir || path.startsWith(`${dir}/`));

/**
 * The bwrap arguments for one run. The agent gets fresh namespaces (it sees no other process) but keeps the
 * network for model calls. Its filesystem holds only: read-only system directories and toolchain, an empty
 * `/tmp`, the private home at the user's home path, and the working copy at `/work`.
 */
export function bwrapArgs(command: SandboxCommand, spec: SandboxSpec): string[] {
  const args = ['--die-with-parent', '--new-session', '--unshare-all', '--share-net'];
  for (const dir of SYSTEM_DIRS) args.push('--ro-bind-try', dir, dir);
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp');
  // The home first: toolchain paths inside it (e.g. ~/.nvm) are mounted on top.
  args.push('--bind', spec.home.source, spec.home.target);
  for (const path of spec.readOnly) {
    if (!isSystemPath(path)) args.push('--ro-bind-try', path, path);
  }
  args.push('--bind', spec.checkout, BWRAP_WORKDIR, '--chdir', BWRAP_WORKDIR);
  args.push('--', command.command, ...command.args);
  return args;
}

const NAMESPACE_HINT =
  'unprivileged user namespaces may be restricted: on Ubuntu, install bubblewrap from apt (it comes with an AppArmor profile) or allow them with sysctl kernel.apparmor_restrict_unprivileged_userns=0';

/** Linux: bubblewrap, a small setuid-free tool also used by Flatpak. No daemon, image or root needed. */
export const bwrapSandbox: Sandbox = {
  kind: 'bwrap',
  autoOn: ['linux'],
  async check() {
    if (process.platform !== 'linux') return { available: false, reason: 'bubblewrap only runs on Linux' };
    if (!(await findExecutable('bwrap', process.env.PATH))) {
      return { available: false, reason: 'bwrap is not installed', hint: 'install bubblewrap, e.g. sudo apt install bubblewrap' };
    }
    try {
      await execFileAsync('bwrap', ['--die-with-parent', '--unshare-all', '--share-net', '--ro-bind', '/', '/', 'true'], {
        timeout: 10_000,
      });
      return { available: true };
    } catch (error) {
      const { stderr, message } = error as { stderr?: string; message: string };
      const detail = (stderr?.trim() || message).split('\n')[0];
      return { available: false, reason: `bwrap cannot create a sandbox (${detail})`, hint: NAMESPACE_HINT };
    }
  },
  workdir: () => BWRAP_WORKDIR,
  wrap: (command, spec) => ({ command: 'bwrap', args: bwrapArgs(command, spec), cwd: spec.checkout, env: { ...spec.env } }),
};
