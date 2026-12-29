import { defineConfig } from "@playwright/test";

const browsers = ["chromium", "webkit"] as const;
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  projects: browsers.map((browserName, i) => ({
    name: browserName,
    use: { browserName, baseURL: `http://127.0.0.1:${4297 + i}` },
  })),
  webServer: browsers.map((_, i) => ({
    command: `node scripts/dev.mjs --port ${4297 + i}`,
    env: { LIST_E2E: "1" },
    port: 4297 + i,
  })),
});
