import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import packageJson from './package.json' with { type: 'json' };

export default defineConfig({
  // Relative asset URLs: the same build works at a domain root and under
  // https://<user>.github.io/<repo>/ without knowing the repository name.
  base: './',
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  server: { port: 5173 },
  // playwright.config.ts expects the preview server on exactly this port.
  preview: { port: 4173, strictPort: true },
  build: {
    target: 'es2023',
    sourcemap: true,
    // three.js is about 600 kB minified. It sits in a chunk of its own that is fetched
    // only when the 3D view is opened, so the size is expected, not a mistake to warn of.
    chunkSizeWarningLimit: 800,
  },
});
