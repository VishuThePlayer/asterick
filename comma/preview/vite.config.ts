import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** A plain page that loads the real side panel; fonts come from the extension's public/ folder. */
export default defineConfig({
  root: 'preview', // relative to comma/, where the scripts run
  publicDir: '../public',
  plugins: [tailwindcss()],
  server: { port: 5179, strictPort: true, fs: { allow: ['..', '../../jobs'] } },
});
