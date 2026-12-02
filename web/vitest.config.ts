import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests only; e2e/ belongs to Playwright. Page tests render server components to static markup.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: { include: ["lib/**/*.test.ts", "app/**/*.test.tsx"] },
});
