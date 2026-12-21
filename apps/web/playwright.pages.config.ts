import { fileURLToPath } from "node:url";

import { defineConfig } from "@playwright/test";

import development from "./playwright.config";
const port = process.env.SCRABBLE_BROWSER_PORT;
// Only specs that need a built Pages bundle run here; the development run covers the rest.
export default defineConfig({
  ...development,
  testIgnore: [],
  testMatch: [
    "**/playable-loop.spec.ts",
    "**/route-recovery.spec.ts",
    "**/production-configuration.spec.ts",
    "**/performance-budgets.spec.ts",
    "**/rematch.spec.ts",
    "**/hosted-account-cookie.spec.ts",
    "**/create-page-network.spec.ts",
  ],
  // The bundle compiles in one shared fixture, and performance timing stays serial.
  fullyParallel: false,
  workers: 1,
  outputDir: "../../test-results/pages-browser",
  webServer: {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    command: `bunx vite preview --config apps/web/vite.config.ts --outDir ../../test-results/pages-build --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/scrabble/`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
