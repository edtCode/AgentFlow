import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const path = id.replaceAll('\\', '/');
          if (
            /\/node_modules\/(react|react-dom|react-router|scheduler)\//.test(
              path,
            )
          )
            return 'react';
          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': process.env.AGENTFLOW_API_TARGET ?? 'http://localhost:3000',
    },
  },
  test: { include: ['tests/unit/**/*.test.{ts,tsx}'], maxWorkers: 2 },
});
