import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.js'],
    // Determinismo por encima de velocidad: cada archivo levanta su propia base
    // en memoria y no debe competir con otro por el mismo estado.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      // index.js abre puerto y https.js lee certificados del disco: se cubren
      // desde los tests de proceso, no desde la suite en memoria.
      exclude: ['src/index.js', 'src/config/https.js', 'src/templates/**']
    }
  }
})
