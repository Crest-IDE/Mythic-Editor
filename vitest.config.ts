import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    benchmark: {
      include: ['benchmarks/**/*.bench.ts']
    }
  },
  resolve: {
    alias: {
      '@mythic': resolve(__dirname, 'src')
    }
  }
});
