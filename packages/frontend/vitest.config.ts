import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    conditions: ["browser"],
  },
  test: {
    bail: process.env.CI ? 1 : 0,
    passWithNoTests: true,
    environment: "jsdom",
    globals: true,
    pool: "threads",
    isolate: true,
    setupFiles: ["./src/test-setup.ts"],
  },
});
