import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Each integration file provisions/install/builds its own backend. Unbounded file
    // workers overlap npm installs and cleanup; keep the default deterministic and bounded.
    fileParallelism: false,
  },
});
