import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// WebContainers need a cross-origin isolated page. Production uses public/_headers.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    headers: isolation,
    // In development, /api goes to the FastAPI backend (uvicorn app.main:app --port 8000).
    proxy: { '/api': { target: 'http://localhost:8000', changeOrigin: true } },
  },
  preview: { headers: isolation },
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 8000 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
