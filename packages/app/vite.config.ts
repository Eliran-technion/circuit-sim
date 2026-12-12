import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import packageJson from './package.json' with { type: 'json' };

/**
 * Lists the part files committed to public/parts/ as parts/index.json, so that the app
 * can load them at start-up (SPEC 15.7): a static site cannot list a folder by itself.
 */
function partsIndex(): Plugin {
  const folder = fileURLToPath(new URL('./public/parts/', import.meta.url));
  const list = (): string => {
    let names: string[] = [];
    try {
      names = readdirSync(folder)
        .filter((name) => name.endsWith('.part.json'))
        .sort();
    } catch {
      // No folder: no parts.
    }
    return JSON.stringify(names);
  };
  return {
    name: 'circuit-sim-parts-index',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split('?')[0]?.endsWith('/parts/index.json') !== true) {
          next();
          return;
        }
        response.setHeader('Content-Type', 'application/json');
        response.end(list());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'parts/index.json', source: list() });
    },
  };
}

export default defineConfig({
  // Relative asset URLs: the same build works at a domain root and under
  // https://<user>.github.io/<repo>/ without knowing the repository name.
  base: './',
  plugins: [react(), partsIndex()],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  server: { port: 5173 },
  // playwright.config.ts expects the preview server on exactly this port.
  preview: { port: 4173, strictPort: true },
  build: {
    target: 'es2023',
    sourcemap: true,
    // three.js (about 600 kB minified) and the Monaco code editor (about 2.8 MB) sit in
    // chunks of their own, fetched only when the 3D view or the Code tab is first opened.
    // Their size is expected, not a mistake to warn of; the start-up chunk is far smaller.
    chunkSizeWarningLimit: 3000,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // The built-in part files are data, fetched at start-up beside the code rather
          // than inside it: the code chunk stays small and the two download in parallel.
          groups: [{ name: 'part-library', test: /[\\/]parts[\\/]library[\\/]/ }],
        },
      },
    },
  },
});
