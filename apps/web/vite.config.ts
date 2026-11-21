import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig(({ mode, command }) => {
  const rootDirectory = fileURLToPath(new URL("../..", import.meta.url));
  const env = loadEnv(mode, rootDirectory, "");
  const apiOrigin = new URL(env.API_ORIGIN || "http://localhost:3001");
  if (command === "serve" && (!['localhost', '127.0.0.1', '[::1]'].includes(apiOrigin.hostname)
    || !['http:', 'https:'].includes(apiOrigin.protocol) || apiOrigin.username || apiOrigin.password
    || apiOrigin.pathname !== '/' || apiOrigin.search || apiOrigin.hash)) {
    throw new Error('Local-only development requires a loopback API_ORIGIN without credentials or paths.');
  }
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
          target: apiOrigin.origin,
          changeOrigin: false,
        },
      },
    },
    preview: { port: 4173 },
    build: { sourcemap: false },
  };
});
