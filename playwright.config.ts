import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 30_000,
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:3000',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'bun run src/server.ts',
      url: 'http://127.0.0.1:3000/api/health',
      reuseExistingServer: true,
      timeout: 20_000,
    },
    {
      command: 'bun run scripts/serve-public.ts',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: true,
      timeout: 20_000,
    },
  ],
})
