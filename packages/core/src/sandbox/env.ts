import { agentEnvironment } from '../runner/agent-env.ts';

/** Variables every sandboxed agent gets when they are set: locale, terminal, proxies, certificates, toolchain. */
export const BASE_SANDBOX_ENV = [
  'PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'LC_*', 'TERM', 'COLORTERM', 'TZ', 'NO_COLOR', 'FORCE_COLOR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'COREPACK_HOME', 'NVM_DIR', 'NVM_BIN',
] as const;

/** Whether `name` matches `pattern`, where `*` stands for any run of characters. */
export function matchesPattern(name: string, pattern: string): boolean {
  const source = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${source}$`).test(name);
}

/**
 * The environment of a sandboxed agent: only the base variables and the ones its host asks for, never
 * anything naming the source repository. Unlike a run without a sandbox, unrelated secrets
 * (`GH_TOKEN`, cloud keys, ...) stay outside.
 */
export async function sandboxEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  options: { repo: string; checkout: string; workdir: string; home: string; allow?: readonly string[] },
): Promise<Record<string, string>> {
  const patterns = [...BASE_SANDBOX_ENV, ...(options.allow ?? [])];
  const picked = Object.fromEntries(
    Object.entries(base).filter(([name, value]) => value !== undefined && patterns.some((p) => matchesPattern(name, p))),
  );
  const env = await agentEnvironment(picked, options.repo, options.checkout);
  return { ...env, HOME: options.home, PWD: options.workdir };
}
