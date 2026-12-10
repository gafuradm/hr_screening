import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const API_TARGET = process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:8100'

export default defineConfig({
  plugins: [tailwindcss(), react()],
  server: {
    port: 5273,
    // Dev-прокси: фронтенд обращается к своему же origin, CORS не нужен.
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
      '/health': { target: API_TARGET, changeOrigin: true },
    },
  },
})
