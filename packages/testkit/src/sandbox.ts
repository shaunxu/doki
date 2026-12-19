/**
 * A sandbox that runs the agent directly, for tests that are not about sandboxing. `auto` picks it on every
 * platform, so such tests do not depend on bubblewrap being installed. Typed structurally, as testkit does not
 * depend on @doki/core.
 */
export function passThroughSandbox(kind = 'test') {
  return {
    kind,
    autoOn: [process.platform] as readonly string[],
    check: async () => ({ available: true }) as const,
    workdir: (checkout: string) => checkout,
    wrap: (
      command: { command: string; args: readonly string[] },
      spec: { checkout: string; env: Readonly<Record<string, string>> },
    ) => ({ command: command.command, args: [...command.args], cwd: spec.checkout, env: { ...spec.env } }),
  };
}
