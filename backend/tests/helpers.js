import request from 'supertest'
import { createApp } from '../src/app.js'

/**
 * App con logging apagado. Por defecto sube los límites de rate limit para que
 * un archivo de tests no se autobloquee; los tests que SÍ ejercen el limiter
 * pasan explícitamente los valores de producción.
 */
export const buildApp = (options = {}) => createApp({
  logging: false,
  authLimit: { limit: 10_000 },
  taskWriteLimit: { limit: 10_000 },
  guestLimit: { limit: 10_000 },
  ...options
})

/** Valores reales de producción, para los tests que verifican el rate limiting. */
export const PROD_AUTH_LIMIT = { windowMs: 10 * 60 * 1000, limit: 15 }
export const PROD_TASK_WRITE_LIMIT = { windowMs: 60 * 1000, limit: 60 }
export const PROD_GUEST_LIMIT = { windowMs: 60 * 60 * 1000, limit: 10 }

let counter = 0

export const uniqueUser = (overrides = {}) => {
  counter += 1
  return {
    username: `usuario${counter}`,
    email: `usuario${counter}@example.invalid`,
    password: 'PasswordDePrueba123',
    ...overrides
  }
}

/** Registra e inicia sesión, devolviendo credenciales listas para usar. */
export const createUserAndLogin = async (app, overrides = {}) => {
  const user = uniqueUser(overrides)

  await request(app).post('/auth/register').send(user)

  const res = await request(app).post('/auth/login').send({
    email: user.email,
    password: user.password
  })

  if (!res.body?.token) {
    throw new Error(`Login falló en el helper: ${res.status} ${JSON.stringify(res.body)}`)
  }

  const payload = JSON.parse(
    Buffer.from(res.body.token.split('.')[1], 'base64').toString('utf8')
  )

  return {
    ...user,
    token: res.body.token,
    id: payload.id,
    auth: (req) => req.set('Authorization', `Bearer ${res.body.token}`)
  }
}

/** Crea una tarea vía API y devuelve el documento tal como lo emite el servidor. */
export const createTask = async (app, user, text = 'Tarea de prueba') => {
  const res = await user.auth(request(app).post('/tasks')).send({ text })
  if (res.status !== 201) {
    throw new Error(`No se pudo crear la tarea: ${res.status} ${JSON.stringify(res.body)}`)
  }
  return res.body
}
