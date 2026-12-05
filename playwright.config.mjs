import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test/browser',
  workers: 1,
  timeout: 90000,
  use: { baseURL: 'http://127.0.0.1:15173', browserName: 'chromium', viewport: { width: 1366, height: 960 } },
  webServer: { command: 'node scripts/e2e-server.mjs', url: 'http://127.0.0.1:15173', timeout: 30000 },
});
