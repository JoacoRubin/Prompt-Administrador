import { describe, it, expect, beforeAll } from 'vitest'
import request from 'supertest'
import mongoose from 'mongoose'
import { buildApp } from '../helpers.js'

describe('GET / — health', () => {
  let app

  beforeAll(() => { app = buildApp() })

  it('responde 200 y reporta la base conectada', async () => {
    const res = await request(app).get('/')

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ success: true, database: 'connected' })
  })

  it('devuelve 503 cuando la base no está conectada', async () => {
    // Se fuerza el estado leído por getDbStatus, sin cerrar la conexión real.
    const spy = vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0)

    const res = await request(app).get('/')

    expect(res.status).toBe(503)
    expect(res.body.success).toBe(false)
    expect(res.body.database).toBe('disconnected')

    spy.mockRestore()
  })
})

describe('Rutas inexistentes', () => {
  let app

  beforeAll(() => { app = buildApp() })

  it('devuelve 404 en JSON, no HTML', async () => {
    const res = await request(app).get('/ruta-que-no-existe')

    expect(res.status).toBe(404)
    expect(res.headers['content-type']).toMatch(/application\/json/)
    expect(res.body.error).toMatchObject({
      message: 'Ruta no encontrada',
      path: '/ruta-que-no-existe',
      method: 'GET'
    })
  })

  it('no filtra la tecnología del servidor en los headers', async () => {
    const res = await request(app).get('/')

    expect(res.headers['x-powered-by']).toBeUndefined()
    expect(res.headers['x-content-type-options']).toBe('nosniff')
  })
})
