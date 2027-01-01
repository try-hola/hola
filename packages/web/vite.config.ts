import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Allow web package to import from the local workspace package
      '@hola/shared': path.resolve(__dirname, '../shared/src'),
    },
  },
  server: {
    host: true,
    port: 5173,
    strictPort: false,
    // Allow Vite dev server to read files from the monorepo root (so it can load @hola/shared via workspace)
    fs: {
      allow: ['..'],
    },
    proxy: {
      // Target the local server by default; the compose dev override points
      // this at the server container (http://hola-server:3001).
      '/api': {
        target: process.env.HOLA_API_PROXY_TARGET || 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  build: {
    rolldownOptions: {
      output: {
        // Vendors the app shell needs on every page load, split out so they stay
        // cached across releases. Everything else follows the page that imports
        // it. (`codeSplitting` replaces the deprecated `manualChunks`.)
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/,
            },
            { name: 'auth-vendor', test: /node_modules[\\/]oidc-client-ts[\\/]/ },
            { name: 'query-vendor', test: /node_modules[\\/]@tanstack[\\/]/ },
          ],
        },
      },
    },
    commonjsOptions: {
      include: [/shared/, /node_modules/],
    },
  },
});
