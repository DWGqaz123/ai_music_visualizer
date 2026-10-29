import { defineConfig } from 'vite';

// public/songs and public/config are symlinks to ../songs and ../config
export default defineConfig({
  server: { port: 5322 },
});
