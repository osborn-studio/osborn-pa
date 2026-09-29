import { assertLocalTestEnvironment } from "./scripts/test-environment.mjs";
import { defineConfig } from "vitest/config";

assertLocalTestEnvironment();

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["__tests__/**/*.test.{js,jsx}"],
    setupFiles: ["./__tests__/setup/llm-config.js"],
  },
});
