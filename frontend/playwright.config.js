import { defineConfig, devices } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const aquí = path.dirname(fileURLToPath(import.meta.url))
const BACKEND_DIR = path.resolve(aquí, '..', 'backend')

const API_PORT = 4700
const APP_PORT = 4701

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',

  use: {
    // localhost y no 127.0.0.1: Vite bindea a localhost y el CORS del backend
    // compara el origen carácter por carácter.
    baseURL: `http://localhost:${APP_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Se conceden por defecto: los tests que verifican el permiso DENEGADO
    // sobrescriben esto con su propio contexto.
    permissions: ['microphone']
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            // Evitan el diálogo de permisos y alimentan getUserMedia con audio
            // sintético. Ver e2e/README.md: esta app no usa getUserMedia, así
            // que el determinismo real lo da el stub de SpeechRecognition.
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            `--use-file-for-fake-audio-capture=${new URL('./e2e/fixtures/comando.wav', import.meta.url).pathname.slice(1)}`
          ]
        }
      }
    }
  ],

  webServer: [
    {
      command: 'node scripts/start-e2e-server.mjs',
      // El cwd importa: mongodb-memory-server resuelve su configuración y su
      // caché de binarios relativo al directorio de trabajo. Lanzado desde
      // frontend/ ignora lo ya descargado y vuelve a bajar MongoDB entero.
      cwd: BACKEND_DIR,
      url: `http://127.0.0.1:${API_PORT}/`,
      reuseExistingServer: !process.env.CI,
      // La primera corrida en una máquina limpia baja el binario de MongoDB.
      timeout: 600_000,
      stdout: 'pipe',
      stderr: 'pipe'
    },
    {
      command: `npx vite --port ${APP_PORT} --strictPort`,
      url: `http://localhost:${APP_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { VITE_API_URL: `http://127.0.0.1:${API_PORT}` }
    }
  ]
})
