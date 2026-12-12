import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

const api = process.env.API_URL || 'http://localhost:4000'
const port = parseInt(process.env.PORT || '8443')

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  build: { sourcemap: false },
  server: {
    host: process.env.DEV_HOST || '127.0.0.1',
    port,
    strictPort: true,
    // The server side isn't part of the browser app.
    watch: { ignored: ['**/server/**', '**/fabric/**', '**/mongodb/**', '**/deploy/**'] },
    proxy: { '/api': api },
  },
  preview: { host: process.env.DEV_HOST || '127.0.0.1', port, proxy: { '/api': api } },
})
