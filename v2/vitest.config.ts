import { fileURLToPath } from "node:url";
import path from "node:path";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@tiers/contracts": path.join(rootDir, "packages/contracts/src/index.ts"),
      "@tiers/core": path.join(rootDir, "packages/core/src/index.ts"),
      "@tiers/git-checkpoint": path.join(rootDir, "packages/git-checkpoint/src/index.ts"),
      "@tiers/providers": path.join(rootDir, "packages/providers/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"],
  },
});
