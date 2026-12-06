import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    env: { LOG_LEVEL: 'silent' },
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 120000,
    coverage: {
      provider: 'v8',
      include: [
        'packages/workflow-engine/src/**/*.ts',
        'packages/ai-engine/src/**/*.ts',
      ],
      reporter: ['text', 'json-summary', 'html'],
      thresholds: {
        'packages/workflow-engine/src/**/*.ts': {
          lines: 80,
          branches: 80,
          statements: 80,
          functions: 80,
        },
      },
    },
  },
});
