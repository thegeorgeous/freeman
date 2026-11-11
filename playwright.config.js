import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/ui',
  fullyParallel: false,
  workers: 1,
  use: { channel: 'chrome', baseURL: 'http://127.0.0.1:5178', headless: true, trace: 'retain-on-failure' },
  webServer: { command: 'bun run dev --host 127.0.0.1 --port 5178 --strictPort', url: 'http://127.0.0.1:5178', reuseExistingServer: false },
});
