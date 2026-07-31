import { describe, it, expect, beforeAll, vi } from 'vitest'
import request from 'supertest'
import bcrypt from 'bcryptjs'
import { User } from '../../src/models/auth.model.js'
import { buildApp, uniqueUser, createUserAndLogin } from '../helpers.js'

// Regresión del hallazgo Crítico F2-001: toma de cuenta anónima mediante un
// operador de Mongo en el token de reset. Si este bloque vuelve a pasar en
// verde con la vulnerabilidad presente, la suite no sirve para nada.
describe('F2-001 — NoSQL injection en reset de contraseña', () => {
  let app
  beforeAll(() => { app = buildApp() })

  const conTokenVigente = async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)
    await request(app).post('/auth/forgot-password').send({ email: user.email })
    return user
  }

  it.each([
    ['$ne', { $ne: null }],
    ['$gt', { $gt: '' }],
    ['$regex', { $regex: '^a' }],
    ['$exists', { $exists: true }],
    ['$nin', { $nin: [] }]
  ])('rechaza el operador %s en el token', async (_label, token) => {
    await conTokenVigente()

    const res = await request(app).post('/auth/reset-password')
      .send({ token, newPassword: 'ClaveDelAtacante2026' })

    expect(res.status).toBe(400)
  })

  it('la contraseña de la víctima queda intacta tras el ataque', async () => {
    const victima = await conTokenVigente()

    await request(app).post('/auth/reset-password')
      .send({ token: { $ne: null }, newPassword: 'ClaveDelAtacante2026' })

    const stored = await User.findOne({ email: victima.email })
    expect(await bcrypt.compare(victima.password, stored.password)).toBe(true)
    expect(await bcrypt.compare('ClaveDelAtacante2026', stored.password)).toBe(false)
  })

  it('la víctima todavía puede iniciar sesión con su contraseña original', async () => {
    const victima = await conTokenVigente()

    await request(app).post('/auth/reset-password')
      .send({ token: { $ne: null }, newPassword: 'ClaveDelAtacante2026' })

    const res = await request(app).post('/auth/login')
      .send({ email: victima.email, password: victima.password })

    expect(res.status).toBe(200)
  })

  it('no se consulta la base cuando el token no es un string válido', async () => {
    await conTokenVigente()
    const spy = vi.spyOn(User, 'findOne')

    await request(app).post('/auth/reset-password')
      .send({ token: { $ne: null }, newPassword: 'ClaveDelAtacante2026' })

    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it.each([
    ['número', 12345],
    ['booleano', true],
    ['array', ['a'.repeat(64)]],
    ['null', null],
    ['hex corto', 'abc123'],
    ['hex largo', 'a'.repeat(65)],
    ['no hexadecimal', 'z'.repeat(64)]
  ])('rechaza un token de tipo/forma inválida: %s', async (_label, token) => {
    await conTokenVigente()

    const res = await request(app).post('/auth/reset-password')
      .send({ token, newPassword: 'ClaveNueva123' })

    expect(res.status).toBe(400)
  })

  it.each([
    ['muy corta', 'abc'],
    ['vacía', ''],
    ['no string', 12345678],
    ['excesivamente larga', 'a'.repeat(129)]
  ])('rechaza una contraseña nueva inválida: %s', async (_label, newPassword) => {
    await conTokenVigente()

    const res = await request(app).post('/auth/reset-password')
      .send({ token: 'a'.repeat(64), newPassword })

    expect(res.status).toBe(400)
  })

  it('el flujo legítimo sigue funcionando: el fix no rompió el reset', async () => {
    const victima = await conTokenVigente()
    const { resetPasswordToken } = await User.findOne({ email: victima.email })

    const res = await request(app).post('/auth/reset-password')
      .send({ token: resetPasswordToken, newPassword: 'ClaveLegitima2026' })

    expect(res.status).toBe(200)
  })

  it('acepta el token en mayúsculas: se normaliza antes de consultar', async () => {
    const victima = await conTokenVigente()
    const { resetPasswordToken } = await User.findOne({ email: victima.email })

    const res = await request(app).post('/auth/reset-password')
      .send({ token: resetPasswordToken.toUpperCase(), newPassword: 'ClaveLegitima2026' })

    expect(res.status).toBe(200)
  })
})

describe('Rechazo de operadores Mongo en toda la superficie', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('bloquea un operador en el login', async () => {
    const res = await request(app).post('/auth/login')
      .send({ email: { $ne: null }, password: { $ne: null } })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('La solicitud contiene campos inválidos')
  })

  it('bloquea un operador en forgot-password', async () => {
    const res = await request(app).post('/auth/forgot-password')
      .send({ email: { $ne: null } })

    expect(res.status).toBe(400)
  })

  it('bloquea un operador anidado en profundidad', async () => {
    const res = await request(app).post('/auth/login')
      .send({ email: { perfil: { datos: { $ne: null } } }, password: 'x' })

    expect(res.status).toBe(400)
  })

  it('bloquea un operador dentro de un array', async () => {
    const res = await request(app).post('/auth/login')
      .send({ email: [{ $gt: '' }], password: 'x' })

    expect(res.status).toBe(400)
  })

  it('bloquea claves con punto, que permiten alcanzar campos anidados', async () => {
    const res = await request(app).post('/auth/login')
      .send({ 'user.password': 'x', email: 'a@example.invalid' })

    expect(res.status).toBe(400)
  })

  it('NO rompe texto legítimo que contiene $ o punto', async () => {
    const user = await createUserAndLogin(buildApp())
    const app2 = buildApp()
    const otro = await createUserAndLogin(app2)

    const res = await otro.auth(request(app2).post('/tasks'))
      .send({ text: 'Pagar $500 a Juan. Avisar el 3.5 del mes' })

    expect(res.status).toBe(201)
    expect(res.body.text).toBe('Pagar $500 a Juan. Avisar el 3.5 del mes')
    expect(user).toBeTruthy()
  })
})

describe('Headers de seguridad', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('aplica los headers de helmet', async () => {
    const res = await request(app).get('/')

    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000')
    expect(res.headers['referrer-policy']).toBe('no-referrer')
    expect(res.headers['content-security-policy']).toBeTruthy()
  })

  it('no expone X-Powered-By', async () => {
    const res = await request(app).get('/')
    expect(res.headers['x-powered-by']).toBeUndefined()
  })

  it('declara Permissions-Policy restrictiva', async () => {
    const res = await request(app).get('/')
    expect(res.headers['permissions-policy']).toContain('microphone=()')
  })
})

describe('Fuga de datos en respuestas de error', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('el 401 no revela si el usuario existe', async () => {
    const res = await request(app).get('/tasks').set('Authorization', 'Bearer basura')

    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Token inválido o expirado')
    expect(JSON.stringify(res.body)).not.toContain('jwt')
  })

  it('ninguna respuesta de auth incluye el hash de la contraseña', async () => {
    const user = uniqueUser()
    const registro = await request(app).post('/auth/register').send(user)
    const login = await request(app).post('/auth/login')
      .send({ email: user.email, password: user.password })

    for (const res of [registro, login]) {
      expect(JSON.stringify(res.body)).not.toMatch(/\$2[aby]\$/)
    }
  })

  it('el token de verificación no viaja en la respuesta del registro', async () => {
    const user = uniqueUser()
    const res = await request(app).post('/auth/register').send(user)

    const stored = await User.findOne({ email: user.email })
    expect(JSON.stringify(res.body)).not.toContain(stored.verificationToken)
  })
})
