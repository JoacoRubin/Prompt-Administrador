// Sesión de invitado: probar la app sin crear cuenta.
//
// El aislamiento entre personas NO lo da el login: lo da el `userId` con el que
// filtra `taskController`. Un invitado es un `User` real y descartable, así que
// el resto de la app no necesita saber que existe. Estos tests fijan justamente
// eso: que la puerta nueva emite identidades distintas, que esas identidades
// quedan aisladas, y que la basura que generan se limpia sola.
import { describe, it, expect, beforeAll } from 'vitest'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { User } from '../../src/models/auth.model.js'
import { Task } from '../../src/models/tasks.model.js'
import { buildApp, createUserAndLogin, PROD_GUEST_LIMIT } from '../helpers.js'

/** Crea un invitado y devuelve token + payload decodificado, listo para usar. */
const createGuest = async (app) => {
  const res = await request(app).post('/auth/guest').send()

  if (!res.body?.token) {
    throw new Error(`No se pudo crear el invitado: ${res.status} ${JSON.stringify(res.body)}`)
  }

  return {
    res,
    token: res.body.token,
    payload: jwt.verify(res.body.token, process.env.JWT_SECRET),
    auth: (req) => req.set('Authorization', `Bearer ${res.body.token}`)
  }
}

describe('POST /auth/guest', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('crea una sesión sin pedir credenciales y devuelve 201', async () => {
    const res = await request(app).post('/auth/guest').send()

    expect(res.status).toBe(201)
    expect(res.body.success).toBe(true)
    expect(res.body.token).toEqual(expect.any(String))
    expect(res.body.user.isGuest).toBe(true)
  })

  it('emite un token que el authMiddleware acepta', async () => {
    const guest = await createGuest(app)

    const res = await guest.auth(request(app).get('/tasks'))

    expect(res.status).toBe(200)
  })

  it('marca el token como invitado', async () => {
    const { payload } = await createGuest(app)

    expect(payload.isGuest).toBe(true)
    expect(payload.id).toEqual(expect.any(String))
  })

  it('nunca expone la contraseña ni un hash', async () => {
    const { res } = await createGuest(app)

    expect(res.body.user).not.toHaveProperty('password')
    expect(JSON.stringify(res.body)).not.toContain('$2')
  })

  // El corazón de la feature: dos personas probando a la vez no se pisan.
  it('da un userId distinto a cada invitado', async () => {
    const uno = await createGuest(app)
    const otro = await createGuest(app)

    expect(uno.payload.id).not.toBe(otro.payload.id)
  })

  it('aísla las tareas: un invitado no ve las del otro', async () => {
    const uno = await createGuest(app)
    const otro = await createGuest(app)

    await uno.auth(request(app).post('/tasks')).send({ text: 'tarea del primero' })

    const listaDelOtro = await otro.auth(request(app).get('/tasks'))

    expect(listaDelOtro.status).toBe(200)
    expect(listaDelOtro.body.data).toEqual([])
  })

  it('aísla al invitado de un usuario registrado', async () => {
    const registrado = await createUserAndLogin(app)
    await registrado.auth(request(app).post('/tasks')).send({ text: 'tarea privada' })

    const guest = await createGuest(app)
    const lista = await guest.auth(request(app).get('/tasks'))

    expect(lista.body.data).toEqual([])
  })

  // El cliente no elige quién es. Si pudiera mandar username/email/isGuest,
  // el endpoint dejaría de ser una puerta y pasaría a ser un registro anónimo.
  it('ignora cualquier cuerpo que le manden', async () => {
    const res = await request(app).post('/auth/guest').send({
      username: 'admin',
      email: 'admin@example.invalid',
      isGuest: false,
      password: 'loQueSea123'
    })

    expect(res.status).toBe(201)
    expect(res.body.user.username).not.toBe('admin')
    expect(res.body.user.email).not.toBe('admin@example.invalid')
    expect(res.body.user.isGuest).toBe(true)
  })
})

describe('Persistencia del invitado', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('guarda el usuario marcado como invitado y con vencimiento futuro', async () => {
    const { payload } = await createGuest(app)

    const stored = await User.findById(payload.id)

    expect(stored.isGuest).toBe(true)
    expect(stored.expiresAt).toBeInstanceOf(Date)
    expect(stored.expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  it('guarda el invitado sin contraseña', async () => {
    const { payload } = await createGuest(app)

    const stored = await User.findById(payload.id)

    expect(stored.password).toBeUndefined()
  })

  it('un usuario registrado sigue naciendo sin vencimiento', async () => {
    const registrado = await createUserAndLogin(app)

    const stored = await User.findById(registrado.id)

    expect(stored.isGuest).toBe(false)
    expect(stored.expiresAt).toBeNull()
  })

  // bcrypt.compare contra un hash ausente no puede ser la única defensa.
  // Aunque el email del invitado es un UUID irrastreable, la cuenta sin
  // contraseña no debe ser alcanzable por /auth/login bajo ninguna circunstancia.
  it('una cuenta de invitado no se puede loguear', async () => {
    const { payload } = await createGuest(app)
    const stored = await User.findById(payload.id)

    // Con contraseña no vacía, para que la request llegue efectivamente al
    // guard y no se quede en la validación de campos obligatorios.
    const res = await request(app).post('/auth/login').send({
      email: stored.email,
      password: 'cualquierCosa123'
    })

    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Credenciales inválidas')
  })
})

describe('Limpieza automática de invitados', () => {
  let app
  beforeAll(async () => {
    app = buildApp()
    await User.init()
    await Task.init()
  })

  it('la colección de usuarios declara el índice TTL', async () => {
    const índices = await User.collection.indexes()
    const ttl = índices.find((i) => JSON.stringify(i.key) === '{"expiresAt":1}')

    expect(ttl, `índices: ${JSON.stringify(índices.map((i) => i.key))}`).toBeDefined()
    expect(ttl.expireAfterSeconds).toBe(0)
  })

  // El TTL de Mongo NO cascadea. Si sólo venciera el User, las tareas del
  // invitado quedarían huérfanas para siempre y el problema volvería por la
  // ventana. Por eso la tarea lleva su propio vencimiento.
  it('la colección de tareas declara el índice TTL', async () => {
    const índices = await Task.collection.indexes()
    const ttl = índices.find((i) => JSON.stringify(i.key) === '{"expiresAt":1}')

    expect(ttl, `índices: ${JSON.stringify(índices.map((i) => i.key))}`).toBeDefined()
    expect(ttl.expireAfterSeconds).toBe(0)
  })

  it('las tareas de un invitado nacen con vencimiento', async () => {
    const guest = await createGuest(app)

    const res = await guest.auth(request(app).post('/tasks')).send({ text: 'tarea efímera' })
    const stored = await Task.findById(res.body._id)

    expect(stored.expiresAt).toBeInstanceOf(Date)
    expect(stored.expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  it('las tareas de un usuario registrado NO vencen', async () => {
    const registrado = await createUserAndLogin(app)

    const res = await registrado.auth(request(app).post('/tasks')).send({ text: 'tarea permanente' })
    const stored = await Task.findById(res.body._id)

    expect(stored.expiresAt).toBeNull()
  })

  it('la tarea del invitado vence junto con su cuenta, no después', async () => {
    const guest = await createGuest(app)

    const res = await guest.auth(request(app).post('/tasks')).send({ text: 'tarea efímera' })
    const tarea = await Task.findById(res.body._id)
    const usuario = await User.findById(guest.payload.id)

    expect(tarea.expiresAt.getTime()).toBeLessThanOrEqual(usuario.expiresAt.getTime())
  })
})

describe('Rate limit de /auth/guest', () => {
  // Es un endpoint de creación de cuentas SIN fricción: sin un límite propio,
  // más estricto que el de /auth, es una invitación a llenar la base gratis.
  it('corta la creación masiva desde la misma IP', async () => {
    const app = buildApp({ guestLimit: PROD_GUEST_LIMIT })

    const permitidas = []
    for (let i = 0; i < PROD_GUEST_LIMIT.limit; i += 1) {
      permitidas.push((await request(app).post('/auth/guest').send()).status)
    }
    const excedida = await request(app).post('/auth/guest').send()

    expect(permitidas.every((s) => s === 201)).toBe(true)
    expect(excedida.status).toBe(429)
    expect(excedida.body.success).toBe(false)
  })

  it('es más estricto que el límite general de /auth', async () => {
    const { PROD_AUTH_LIMIT } = await import('../helpers.js')

    expect(PROD_GUEST_LIMIT.limit).toBeLessThan(PROD_AUTH_LIMIT.limit)
  })
})
