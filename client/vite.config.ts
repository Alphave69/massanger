import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true, // не уезжать молча на 5174, если порт занят
    open: !process.env.CI, // сам открывает браузер при запуске
    proxy: {
      '/api': 'http://localhost:3001',
      '/files/': 'http://localhost:3001',
      '/download/': 'http://localhost:3001',
      '/socket.io': { target: 'http://localhost:3001', ws: true },
    },
  },
})
