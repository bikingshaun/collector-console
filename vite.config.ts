import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const api = `http://127.0.0.1:${process.env.PORT || 4390}`;

export default defineConfig({
  root: 'web',
  plugins: [svelte()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { '/api': api, '/covers': api, '/ws': { target: api, ws: true } },
  },
});
