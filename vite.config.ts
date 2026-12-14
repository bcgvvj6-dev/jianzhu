import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  // Android WebView 与 Windows WebView2 均为 Chromium 内核
  build: { target: 'es2022' },
  test: {
    // 核心逻辑与识别后处理都是纯函数，一起放在 node 环境里跑
    include: ['src/core/**/*.test.ts', 'src/ocr/**/*.test.ts'],
    environment: 'node',
  },
});
