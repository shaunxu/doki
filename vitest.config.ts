import { defineConfig } from 'vitest/config';

// Root entry: `pnpm test` runs every package as its own Vitest project.
export default defineConfig({
  test: {
    projects: [
      'packages/*/vitest.config.ts',
      'packages/adapters/*/vitest.config.ts',
      'apps/*/vitest.config.ts',
      'scripts/vitest.config.ts',
    ],
  },
});
