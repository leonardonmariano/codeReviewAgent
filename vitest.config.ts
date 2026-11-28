import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      // index.ts only wires @actions/* into run(); run.ts holds the logic and is unit
      // tested, and tests/dist.test.ts runs the bundled entry point end to end.
      exclude: ['src/index.ts'],
    },
  },
});
