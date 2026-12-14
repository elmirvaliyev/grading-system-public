import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60000,
    hookTimeout: 120000,
    // builds the PostgreSQL template database (migrations + seed + reference data) once per run
    globalSetup: ['tests/global-setup.ts'],
  },
});
