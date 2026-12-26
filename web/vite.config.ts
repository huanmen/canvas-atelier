import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// base 用相对路径，打包产物放到任意子目录都能打开
export default defineConfig(({ mode }) => {
  // 只影响 npm run dev：把接口转给 STUDIO_API_TARGET 指定的后端。地址写在环境变量或 .env.local 里，不进代码，也不会打进产物
  const target = loadEnv(mode, '.', 'STUDIO_').STUDIO_API_TARGET
  const route = { target, changeOrigin: true }
  return {
    base: './',
    plugins: [react(), tailwindcss()],
    server: target ? { proxy: { '/api': route, '/_studio': route } } : {},
  }
})
