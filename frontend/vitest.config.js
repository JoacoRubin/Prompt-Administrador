import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.js'],
    // Sólo la suite de Vitest. Los .spec.js de e2e/ los corre Playwright, que
    // tiene su propio runner y su propio ciclo de vida.
    include: ['tests/**/*.{test,spec}.{js,jsx}'],
    // La app lee la base del API de import.meta.env; sin esto las URLs
    // quedarían "undefined/tasks" y MSW no interceptaría nada.
    env: {
      VITE_API_URL: 'http://api.test.invalid'
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,jsx}'],
      exclude: ['src/main.jsx', 'src/router/**']
    }
  }
})
