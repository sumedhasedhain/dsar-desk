import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4205',
    channel: process.env.CI ? undefined : 'chrome',
    trace: 'retain-on-failure',
  },
});
