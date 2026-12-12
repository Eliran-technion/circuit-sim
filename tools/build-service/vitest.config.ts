import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'build-service',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
