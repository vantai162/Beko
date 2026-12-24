import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const serverUrl = process.env.BEKO_SERVER_URL ?? "http://localhost:5080";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    // Lets other devices on the LAN open the dev server as viewers.
    host: true,
    fs: {
      allow: [".", "../docs"],
    },
    proxy: {
      "/api": serverUrl,
      "/hubs": { target: serverUrl, ws: true },
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
