import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const garden = resolve(import.meta.dirname, 'garden.html');

// The browser and local development can load the curated songs under public/.
export default defineConfig(({ mode }) => ({
  publicDir: mode === 'desktop' ? false : 'public',
  server: { port: 5322 },
  build: mode === 'desktop' ? {
    outDir: resolve(import.meta.dirname, '../desktop/out/renderer'),
    emptyOutDir: true,
    rollupOptions: { input: garden },
  } : {
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        garden,
      },
    },
  },
}));
