import { defineConfig } from "@playwright/test";

const port = process.env.TICANG_TEST_PORT ?? "4173";
const previewUrl = `http://127.0.0.1:${port}`;
const nodeExecutable = `"${process.execPath}"`;

export default defineConfig({
  testDir: "./tests/prototype",
  timeout: 40_000,
  use: {
    baseURL: previewUrl,
    launchOptions: {
      executablePath: process.platform === "linux" ? process.env.CHROME_PATH : "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    },
    viewport: { width: 1100, height: 1100 },
  },
  webServer: {
    command: `${nodeExecutable} ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${port} --strictPort`,
    url: previewUrl,
    reuseExistingServer: true,
  },
});
