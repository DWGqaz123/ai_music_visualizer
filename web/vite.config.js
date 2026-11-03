import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// public/songs and public/config are symlinks to ../songs and ../config
export default defineConfig({
  server: { port: 5322 },
  build: {
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        garden: resolve(import.meta.dirname, 'garden.html'),
      },
    },
  },
});
