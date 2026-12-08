import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';

const backend = 'http://127.0.0.1:7878';
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd());
  const mock = (process.env.VITE_MOCK ?? env.VITE_MOCK) === '1';
  return {
    base: './',
    plugins: [react(), {
      name: 'theme-bootstrap',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'theme.js', source: readFileSync(new URL('./theme.js', import.meta.url)) });
      },
    }],
    define: { __MOCK_READ_ONLY__: JSON.stringify((process.env.VITE_MOCK_READ_ONLY ?? env.VITE_MOCK_READ_ONLY) === '1') },
    publicDir: mock ? 'mock/media' : false,
    worker: {
      format: 'es',
      plugins: () => [{
        name: 'worker-entity-decoder',
        enforce: 'pre',
        resolveId(source, importer) {
          if (source === 'decode-named-character-reference' && importer) return createRequire(importer).resolve(source);
        },
      }],
    },
    resolve: {
      conditions: command === 'serve' ? ['worker', ...defaultClientConditions] : [...defaultClientConditions],
      alias: {
        '@contract': fileURLToPath(new URL('../contract/api.ts', import.meta.url)),
        '@implementation': fileURLToPath(new URL(mock ? './src/api/mock.ts' : './src/api/fetch.ts', import.meta.url)),
      },
    },
    server: {
      fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(new URL('../contract', import.meta.url))] },
      proxy: {
        '/api': {
          target: backend,
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyReq', (proxyReq, req) => {
              if (req.headers.origin === `http://${req.headers.host}`) proxyReq.setHeader('origin', backend);
            });
          },
        },
      },
    },
  };
});
