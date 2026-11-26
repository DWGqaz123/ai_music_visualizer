import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const garden = resolve(import.meta.dirname, 'garden.html');
const community = {
  index: resolve(import.meta.dirname, 'index.html'),
  workbench: resolve(import.meta.dirname, 'workbench.html'),
  preview: resolve(import.meta.dirname, 'preview.html'),
};

// The browser and local development can load the curated songs under public/.
export default defineConfig(({ mode }) => ({
  ...(mode === 'community' ? { base: './' } : {}),
  publicDir: mode === 'desktop' || mode === 'community' ? false : 'public',
  server: { port: 5322 },
  build: mode === 'desktop' ? {
    outDir: resolve(import.meta.dirname, '../desktop/out/renderer'),
    emptyOutDir: true,
    rollupOptions: { input: garden },
  } : {
    rollupOptions: {
      input: mode === 'community' ? community : { ...community, garden },
    },
  },
}));
