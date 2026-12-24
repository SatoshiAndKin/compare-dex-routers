import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    bail: process.env.CI ? 1 : 0,
    pool: "threads",
    isolate: true,
    retry: 2,
    reporters: ["verbose"],
    benchmark: {
      reporters: ["verbose"],
    },
    coverage: {
      provider: "v8",
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
