import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), '');
  return {
    plugins: [vue()],
    server: {
      port: 5173,
      strictPort: true,
      fs: { allow: ['.', fileURLToPath(new URL('../shared', import.meta.url))] },
      proxy: {
        '/api': {
          target: env.API_PROXY_TARGET || 'http://127.0.0.1:18080',
          changeOrigin: true,
          timeout: 250000,
          proxyTimeout: 250000,
          configure(proxy) {
            // Browser requests are same-origin to Vite. Do not forward the
            // browser Origin to the upstream API, whose CORS allowlist is for
            // direct origins and may not include the LAN address used here.
            proxy.on('proxyReq', (request) => request.removeHeader('origin'));
          },
        },
      },
    },
    build: { sourcemap: false },
  };
});
