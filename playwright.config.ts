import {defineConfig} from '@playwright/test';
export default defineConfig({
  testDir:'tests/e2e',timeout:30_000,workers:1,
  use:{baseURL:process.env.TEST_ORIGIN??'http://127.0.0.1:4178',channel:process.env.PLAYWRIGHT_CHANNEL,headless:true},
});
