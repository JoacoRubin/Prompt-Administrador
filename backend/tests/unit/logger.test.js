// Regresión de F3-001: el logger escribía a disco de forma síncrona y sin
// retención. Ahora devuelve una línea JSON para stdout. Lo que se verifica acá
// es el contrato: qué campos emite y, sobre todo, cuáles NO.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { logger } from '../../src/middleware/logger.js'

const tokensFalsos = ({ status = '200', method = 'GET', responseTime = '12.5' } = {}) => ({
  status: () => status,
  method: () => method,
  'response-time': () => responseTime,
  date: () => '2026-07-31T00:00:00.000Z'
})

describe('logger HTTP [F3-001]', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('devuelve una única línea JSON parseable', () => {
    const salida = logger(tokensFalsos(), { route: { path: '/tasks' } }, {})

    expect(salida).not.toContain('\n')
    expect(() => JSON.parse(salida)).not.toThrow()
  })

  it('emite exactamente los campos del contrato', () => {
    const salida = JSON.parse(logger(tokensFalsos(), { route: { path: '/tasks' } }, {}))

    expect(Object.keys(salida).sort()).toEqual(
      ['method', 'responseTime', 'route', 'status', 'timestamp'].sort()
    )
  })

  it('registra la plantilla de ruta, no la URL con datos', () => {
    const req = {
      route: { path: '/verify-email/:token' },
      originalUrl: '/auth/verify-email/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4'
    }

    const salida = logger(tokensFalsos(), req, {})

    expect(salida).toContain('/verify-email/:token')
    // El token real NO debe aparecer: es lo que motivó F2-012.
    expect(salida).not.toContain('a1b2c3d4e5f6')
  })

  it('marca las rutas sin match en vez de filtrar la URL cruda', () => {
    const salida = JSON.parse(logger(tokensFalsos(), { originalUrl: '/lo-que-sea' }, {}))

    expect(salida.route).toBe('<unmatched>')
  })

  it.each([
    ['ruta vacía', { route: { path: '' } }],
    ['route no string', { route: { path: 123 } }],
    ['sin route', {}]
  ])('no explota con %s', (_label, req) => {
    expect(() => logger(tokensFalsos(), req, {})).not.toThrow()
  })

  it('normaliza un status no numérico a null', () => {
    const salida = JSON.parse(
      logger(tokensFalsos({ status: 'undefined' }), { route: { path: '/' } }, {})
    )

    expect(salida.status).toBeNull()
  })

  it('normaliza un response-time no numérico a null', () => {
    const salida = JSON.parse(
      logger(tokensFalsos({ responseTime: '-' }), { route: { path: '/' } }, {})
    )

    expect(salida.responseTime).toBeNull()
  })

  it('nunca incluye headers, body ni credenciales', () => {
    const req = {
      route: { path: '/login' },
      headers: { authorization: 'Bearer token-secretisimo', cookie: 'sesion=abc' },
      body: { email: 'usuario@example.invalid', password: 'ClaveSuperSecreta' },
      ip: '203.0.113.9'
    }

    const salida = logger(tokensFalsos(), req, {})

    for (const secreto of ['token-secretisimo', 'ClaveSuperSecreta', 'usuario@example.invalid', '203.0.113.9', 'sesion=abc']) {
      expect(salida).not.toContain(secreto)
    }
  })

  it('no dispara alerta por email ante respuestas 2xx, 3xx o 4xx', async () => {
    const { sendEmail } = await import('../../src/config/email.js')
    const spy = vi.spyOn({ sendEmail }, 'sendEmail')

    for (const status of ['200', '301', '400', '404', '429']) {
      logger(tokensFalsos({ status }), { route: { path: '/' } }, {})
    }

    expect(spy).not.toHaveBeenCalled()
  })

  it('sigue devolviendo la línea de log aunque el envío de alerta falle', () => {
    // Sin transporter configurado, sendEmail rechaza: el .catch interno debe
    // absorberlo sin romper el pipeline de logging.
    const salida = logger(tokensFalsos({ status: '500' }), { route: { path: '/tasks' } }, {})

    expect(JSON.parse(salida).status).toBe(500)
  })
})
