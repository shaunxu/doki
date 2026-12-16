import { defineConfig } from 'vitest/config';

// Shared by every package's vitest.config.ts.
// The "@doki/source" condition makes workspace imports resolve to src/*.ts,
// so tests never need a prior build.
export default defineConfig({
  resolve: { conditions: ['@doki/source'] },
  ssr: { resolve: { conditions: ['@doki/source'] } },
  test: {
    testTimeout: 30_000,
  },
});
