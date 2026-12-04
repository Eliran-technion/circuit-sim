import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'part-cli',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
