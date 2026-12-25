import { defineConfig } from '@playwright/test';
import { DAY } from './e2e/day';

// Set E2E_URL to test a server that is already running, started with NEWBOOKS_TODAY set to the day in e2e/day.ts.
// Otherwise a production build is started with a fresh demonstration on that day.
const url = process.env.E2E_URL, port = 3210;
export default defineConfig({
  testDir: 'e2e', workers: 1, timeout: 120_000, expect: { timeout: 15_000 }, reporter: 'list', outputDir: '.data/e2e-results',
  use: { baseURL: url ?? `http://localhost:${port}`, locale: 'en-GB', timezoneId: 'Europe/London', trace: 'retain-on-failure', actionTimeout: 12_000, navigationTimeout: 30_000, viewport: { width: 1360, height: 900 } },
  webServer: url ? undefined : {
    command: `node -e "require('fs').rmSync('.data/e2e',{recursive:true,force:true})" && npx next start -p ${port}`,
    url: `http://localhost:${port}/login`, timeout: 180_000, env: { PGLITE_DIR: '.data/e2e', DATABASE_URL: '', NEWBOOKS_DEMO: 'on', NEWBOOKS_TODAY: DAY, NEWBOOKS_DAILY: 'off', CRON_SECRET: 'e2e-cron-secret-0000', INBOUND_SECRET: 'e2e-inbound-secret-0000', INBOUND_DOMAIN: 'in.example' },
  },
});
