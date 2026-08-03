import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // `coverage` es salida generada por vitest: lintearla reporta problemas de
  // código que nadie escribió ni puede arreglar.
  globalIgnores(['dist', 'coverage']),
  // Configuración y tests de integración corren en Node, no en el navegador.
  // Sin esto, cada `process.env` se reporta como variable no definida.
  {
    files: ['*.config.js', 'e2e/**/*.js', 'tests/**/*.{js,jsx}'],
    languageOptions: {
      globals: { ...globals.node }
    }
  },
  {
    files: ['**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
    },
  },
])
