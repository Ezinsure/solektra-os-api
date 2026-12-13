import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["test/**/*.e2e-spec.ts"],
    fileParallelism: false,
    // Booting the app and cleaning the database can take longer than the 10 second default on a busy machine.
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
