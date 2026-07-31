import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, afterAll, beforeAll, vi } from 'vitest'
import { server, db } from './mocks/server.js'

beforeAll(() => {
  // `error` corta el test si la app llama a un endpoint que nadie declaró:
  // una request no mockeada es un hallazgo, no ruido.
  server.listen({ onUnhandledRequest: 'error' })
})

afterEach(() => {
  server.resetHandlers()
  db.reset()
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
})

afterAll(() => server.close())

// jsdom no implementa navegación real; varias pantallas hacen window.location.href = ...
delete window.location
window.location = { href: '', assign: vi.fn(), replace: vi.fn() }
