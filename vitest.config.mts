import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The sample has its own tests, which only pass with the built plugin installed.
    include: ["test/**/*.test.ts"],
    environment: "node",
    globalSetup: ["test/helpers/buildPlugin.ts"],
    restoreMocks: true,
    // Each test can compile a full TypeScript program.
    testTimeout: 30_000,
  },
});
