import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const webDir = path.dirname(fileURLToPath(import.meta.url));
const contractsEntry = path.resolve(
  webDir,
  "../../packages/contracts/src/index.ts",
);

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@tiers/contracts": contractsEntry,
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:48100",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:48100",
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
