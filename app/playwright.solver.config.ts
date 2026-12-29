import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/solver",
  testMatch: "**/*.mock.ts",
  workers: 1,
  timeout: 45_000,
  use: {
    baseURL: "http://127.0.0.1:4189",
    viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true,
    serviceWorkers: "block", screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 4189 --strictPort",
    env: { VITE_SOLVER_ENABLED: "true" },
    url: "http://127.0.0.1:4189",
  },
});
