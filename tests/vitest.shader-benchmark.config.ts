import { defineConfig } from "vitest/config";
import browser from "./vitest.config";

export default defineConfig({
  ...browser,
  test: {
    ...browser.test,
    include: ["src/shader-compiler/**/*.benchmark.ts"],
    testTimeout: 120_000
  }
});
