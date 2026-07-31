import { describe, it, expect, beforeAll } from 'vitest'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { User } from '../../src/models/auth.model.js'
import { buildApp, uniqueUser, createUserAndLogin, PROD_AUTH_LIMIT } from '../helpers.js'

describe('POST /auth/register', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('registra un usuario nuevo y devuelve 201', async () => {
    const user = uniqueUser()
    const res = await request(app).post('/auth/register').send(user)

    expect(res.status).toBe(201)
    expect(res.body.success).toBe(true)
    expect(res.body.user.email).toBe(user.email)
    expect(res.body.user).not.toHaveProperty('password')
  })

  it('nunca devuelve el hash de la contraseña', async () => {
    const user = uniqueUser()
    const res = await request(app).post('/auth/register').send(user)

    expect(JSON.stringify(res.body)).not.toContain('$2b$')
    expect(JSON.stringify(res.body)).not.toContain(user.password)
  })

  it('persiste la contraseña hasheada, nunca en claro', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const stored = await User.findOne({ email: user.email })
    expect(stored.password).not.toBe(user.password)
    expect(stored.password).toMatch(/^\$2[aby]\$/)
  })

  it('devuelve 409 si el email ya está registrado', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const res = await request(app).post('/auth/register').send({
      ...uniqueUser(),
      email: user.email
    })

    expect(res.status).toBe(409)
  })

  it('devuelve 409 si el username ya está registrado', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const res = await request(app).post('/auth/register').send({
      ...uniqueUser(),
      username: user.username
    })

    expect(res.status).toBe(409)
  })

  it.each([
    ['sin username', { email: 'a@example.invalid', password: 'Password123' }],
    ['sin email', { username: 'alguien', password: 'Password123' }],
    ['sin password', { username: 'alguien', email: 'a@example.invalid' }],
    ['todo vacío', {}],
    ['strings vacíos', { username: '', email: '', password: '' }]
  ])('devuelve 400 %s', async (_label, body) => {
    const res = await request(app).post('/auth/register').send(body)
    expect(res.status).toBe(400)
  })

  it('el índice único impide duplicados aunque se escriba directo en la base', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    await expect(
      User.create({ username: 'otro', email: user.email, password: 'hash' })
    ).rejects.toMatchObject({ code: 11000 })
  })

  it('acepta unicode y acentos en el username', async () => {
    const user = uniqueUser({ username: 'Ñandú Müller 😀' })
    const res = await request(app).post('/auth/register').send(user)

    expect(res.status).toBe(201)
    const stored = await User.findOne({ email: user.email })
    expect(stored.username).toBe('Ñandú Müller 😀')
  })

  it('normaliza el email a minúsculas', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send({
      ...user,
      email: user.email.toUpperCase()
    })

    const stored = await User.findOne({ email: user.email })
    expect(stored).not.toBeNull()
  })
})

describe('POST /auth/login', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('devuelve un JWT válido con las credenciales correctas', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const res = await request(app).post('/auth/login').send({
      email: user.email,
      password: user.password
    })

    expect(res.status).toBe(200)
    expect(res.body.token).toBeTruthy()

    const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET)
    expect(decoded.email).toBe(user.email)
    expect(decoded).not.toHaveProperty('password')
    expect(decoded.exp - decoded.iat).toBe(3600)
  })

  it('devuelve 401 con contraseña incorrecta', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const res = await request(app).post('/auth/login').send({
      email: user.email,
      password: 'ContraseñaEquivocada999'
    })

    expect(res.status).toBe(401)
    expect(res.body.token).toBeUndefined()
  })

  it('devuelve 401 si el usuario no existe', async () => {
    const res = await request(app).post('/auth/login').send({
      email: 'nadie@example.invalid',
      password: 'Password123'
    })

    expect(res.status).toBe(401)
  })

  it('usa el mismo mensaje para usuario inexistente y contraseña incorrecta', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const wrongPass = await request(app).post('/auth/login')
      .send({ email: user.email, password: 'Equivocada123' })
    const noUser = await request(app).post('/auth/login')
      .send({ email: 'nadie@example.invalid', password: 'Equivocada123' })

    expect(wrongPass.body.error).toBe(noUser.body.error)
  })

  it('devuelve 400 si faltan credenciales', async () => {
    const res = await request(app).post('/auth/login').send({})
    expect(res.status).toBe(400)
  })
})

describe('Autorización con JWT', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('rechaza un token firmado con otro secreto', async () => {
    const impostor = jwt.sign({ id: '507f1f77bcf86cd799439011' }, 'secreto-del-atacante')

    const res = await request(app).get('/tasks').set('Authorization', `Bearer ${impostor}`)

    expect(res.status).toBe(401)
  })

  it('rechaza un token expirado', async () => {
    const expired = jwt.sign(
      { id: '507f1f77bcf86cd799439011' },
      process.env.JWT_SECRET,
      { expiresIn: '-1h' }
    )

    const res = await request(app).get('/tasks').set('Authorization', `Bearer ${expired}`)

    expect(res.status).toBe(401)
  })

  it('rechaza un token con la firma manipulada', async () => {
    const user = await createUserAndLogin(app)
    const [header, payload] = user.token.split('.')
    const tampered = `${header}.${payload}.firmaInventada`

    const res = await request(app).get('/tasks').set('Authorization', `Bearer ${tampered}`)

    expect(res.status).toBe(401)
  })

  it.each([
    ['sin header', undefined],
    ['header vacío', ''],
    ['sin el prefijo Bearer', 'abc.def.ghi'],
    ['Bearer sin token', 'Bearer '],
    ['esquema equivocado', 'Basic abc.def.ghi']
  ])('devuelve 401 %s', async (_label, header) => {
    const req = request(app).get('/tasks')
    if (header !== undefined) req.set('Authorization', header)

    const res = await req
    expect(res.status).toBe(401)
  })
})

describe('Recuperación de contraseña', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('responde igual exista o no la cuenta, para no enumerar usuarios', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const existing = await request(app).post('/auth/forgot-password').send({ email: user.email })
    const missing = await request(app).post('/auth/forgot-password').send({ email: 'nadie@example.invalid' })

    expect(existing.status).toBe(200)
    expect(missing.status).toBe(200)
    expect(existing.body.message).toBe(missing.body.message)
  })

  it('genera un token de reset con vencimiento', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)
    await request(app).post('/auth/forgot-password').send({ email: user.email })

    const stored = await User.findOne({ email: user.email })
    expect(stored.resetPasswordToken).toMatch(/^[a-f0-9]{64}$/)
    expect(stored.resetPasswordExpires.getTime()).toBeGreaterThan(Date.now())
  })

  it('cambia la contraseña con un token válido y permite entrar con la nueva', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)
    await request(app).post('/auth/forgot-password').send({ email: user.email })

    const { resetPasswordToken } = await User.findOne({ email: user.email })
    const nuevaClave = 'ClaveFlamanteSegura456'

    const reset = await request(app).post('/auth/reset-password').send({
      token: resetPasswordToken,
      newPassword: nuevaClave
    })
    expect(reset.status).toBe(200)

    const conNueva = await request(app).post('/auth/login')
      .send({ email: user.email, password: nuevaClave })
    expect(conNueva.status).toBe(200)

    const conVieja = await request(app).post('/auth/login')
      .send({ email: user.email, password: user.password })
    expect(conVieja.status).toBe(401)
  })

  it('consume el token: no se puede reutilizar', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)
    await request(app).post('/auth/forgot-password').send({ email: user.email })

    const { resetPasswordToken } = await User.findOne({ email: user.email })

    const primero = await request(app).post('/auth/reset-password')
      .send({ token: resetPasswordToken, newPassword: 'PrimeraClave123' })
    expect(primero.status).toBe(200)

    const segundo = await request(app).post('/auth/reset-password')
      .send({ token: resetPasswordToken, newPassword: 'SegundaClave123' })
    expect(segundo.status).toBe(400)
  })

  it('rechaza un token vencido', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)
    await request(app).post('/auth/forgot-password').send({ email: user.email })

    const stored = await User.findOne({ email: user.email })
    stored.resetPasswordExpires = new Date(Date.now() - 1000)
    await stored.save()

    const res = await request(app).post('/auth/reset-password').send({
      token: stored.resetPasswordToken,
      newPassword: 'ClaveNueva123'
    })

    expect(res.status).toBe(400)
  })
})

describe('Verificación de email', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('verifica la cuenta con el token emitido en el registro', async () => {
    const user = uniqueUser()
    await request(app).post('/auth/register').send(user)

    const { verificationToken } = await User.findOne({ email: user.email })
    const res = await request(app).get(`/auth/verify-email/${verificationToken}`)

    expect(res.status).toBe(200)

    const verified = await User.findOne({ email: user.email })
    expect(verified.isVerified).toBe(true)
    expect(verified.verificationToken).toBeNull()
  })

  it('rechaza un token de verificación inexistente', async () => {
    const res = await request(app).get('/auth/verify-email/token-que-no-existe')
    expect(res.status).toBe(400)
  })
})

describe('Rate limiting de /auth con los valores de producción', () => {
  it('devuelve 429 después de 15 intentos en la misma ventana', async () => {
    const app = buildApp({ authLimit: PROD_AUTH_LIMIT })
    const codes = []

    for (let i = 0; i < 18; i++) {
      const res = await request(app).post('/auth/login')
        .send({ email: 'nadie@example.invalid', password: 'Password123' })
      codes.push(res.status)
    }

    expect(codes.filter((c) => c === 429).length).toBe(3)
    expect(codes.indexOf(429)).toBe(15)
  })
})
