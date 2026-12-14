import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Links in the built page's head for what the first screen needs before the CSS or the entry asks: the two fonts
 * of the first paint, and the Markdown chunk, which the entry imports lazily. `crossorigin` is required on a font
 * preload even on the same origin, or the font is fetched twice.
 */
function preload(fonts: RegExp[], modules: RegExp[]): Plugin {
  return {
    name: "asterick-preload",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {});
        const link = (file: string, attrs: Record<string, string | boolean>) => ({ tag: "link", attrs: { href: `/${file}`, ...attrs }, injectTo: "head-prepend" as const });
        return [
          ...files.filter((file) => fonts.some((font) => font.test(file))).map((file) => link(file, { rel: "preload", as: "font", type: "font/woff2", crossorigin: true })),
          ...files.filter((file) => modules.some((module) => module.test(file))).map((file) => link(file, { rel: "modulepreload", crossorigin: true })),
        ];
      },
    },
  };
}

// The Rust server serves the built app from web/dist and owns /api.
// Geist and Source Serif roman only: Geist Mono and the italic are not on the first screen.
export default defineConfig({
  plugins: [react(), tailwindcss(), preload([/(^|\/)geist-latin-wght-normal-[\w-]+\.woff2$/, /(^|\/)source-serif-4-latin-wght-normal-[\w-]+\.woff2$/], [/(^|\/)Markdown-[\w-]+\.js$/])],
  build: { outDir: "../web/dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8790" } },
});
