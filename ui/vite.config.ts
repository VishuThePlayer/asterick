import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Rust server serves the built app from web/dist and owns /api.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "../web/dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8790" } },
});
