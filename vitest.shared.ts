import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests import workspace packages from source; runtime images import the built dist.
const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@ph/shared': src('./packages/shared/src/index.ts'),
      '@ph/sheet-codec': src('./packages/sheet-codec/src/index.ts'),
    },
  },
  test: { testTimeout: 30_000, hookTimeout: 60_000, fileParallelism: false, env: { LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent' } },
});
