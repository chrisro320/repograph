import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const backend = 'http://127.0.0.1:7878';
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  const mock = (process.env.VITE_MOCK ?? env.VITE_MOCK) === '1';
  return {
    base: './',
    plugins: [react()],
    define: { __MOCK_READ_ONLY__: JSON.stringify((process.env.VITE_MOCK_READ_ONLY ?? env.VITE_MOCK_READ_ONLY) === '1') },
    publicDir: mock ? 'mock/media' : false,
    resolve: { alias: {
      '@contract': fileURLToPath(new URL('../contract/api.ts', import.meta.url)),
      '@implementation': fileURLToPath(new URL(mock ? './src/api/mock.ts' : './src/api/fetch.ts', import.meta.url)),
    } },
    server: {
      fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(new URL('../contract', import.meta.url))] },
      proxy: {
        '/api': {
          target: backend,
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyReq', (proxyReq, req) => {
              // Preserve the server's same-origin check across the development proxy.
              if (req.headers.origin === `http://${req.headers.host}`) proxyReq.setHeader('origin', backend);
            });
          },
        },
      },
    },
  };
});
