import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    conditions: ["browser"],
  },
  test: {
    bail: process.env.CI ? 1 : 0,
    // Shared CI guests can spend several seconds on the first jsdom render or SDK import.
    testTimeout: process.env.CI ? 15_000 : 5_000,
    passWithNoTests: true,
    environment: "jsdom",
    globals: true,
    pool: "threads",
    isolate: true,
    setupFiles: ["./src/test-setup.ts"],
  },
});
