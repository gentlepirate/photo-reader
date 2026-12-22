import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version)
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    // 降到 es2017：安卓 WebView 版本参差不齐，es2022 产物在 Chrome 94 以下会直接语法报错白屏。
    target: 'es2017',
    modulePreload: false,
    sourcemap: false
  },
  server: {
    host: '127.0.0.1',
    port: 5173
  }
});
