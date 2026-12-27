import { defineConfig } from "vite";
export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 41801,
    proxy: { "/api": "http://127.0.0.1:" + (process.env.CLOUD_PORT || 41800) },
  },
});
