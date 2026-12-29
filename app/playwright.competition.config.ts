import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/competition",
  timeout: 120_000,
  workers: 1,
  expect: { timeout: 7000 },
  use: {
    baseURL: "http://127.0.0.1:4187",
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    actionTimeout: 8000,
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "python3 -m http.server 4187 --bind 127.0.0.1 --directory dist/client",
    url: "http://127.0.0.1:4187",
    stdout: "ignore",
    stderr: "ignore",
  },
});
