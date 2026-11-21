import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig(({ mode }) => {
  const rootDirectory = fileURLToPath(new URL("../..", import.meta.url));
  const env = loadEnv(mode, rootDirectory, "");
  return {
    envDir: rootDirectory,
    plugins: [react(), tailwindcss()],
    // Nest consumes the compiled CommonJS package; Vite consumes its typed ESM source.
    resolve: {
      alias: {
        "@caredesk/shared": fileURLToPath(
          new URL("../../packages/shared/src/index.ts", import.meta.url),
        ),
      },
    },
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": {
          target: env.API_ORIGIN || "http://localhost:3001",
          changeOrigin: false,
        },
      },
    },
    preview: { port: 4173 },
    build: { sourcemap: false },
  };
});
