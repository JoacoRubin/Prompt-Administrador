import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import request from 'supertest'
import mongoose from 'mongoose'
import { Task } from '../../src/models/tasks.model.js'
import { buildApp, createUserAndLogin, createTask, PROD_TASK_WRITE_LIMIT } from '../helpers.js'

describe('POST /tasks', () => {
  let app, user
  beforeAll(async () => { app = buildApp() })

  it('crea una tarea y la asocia al usuario autenticado', async () => {
    user = await createUserAndLogin(app)
    const res = await user.auth(request(app).post('/tasks')).send({ text: 'Comprar leche' })

    expect(res.status).toBe(201)
    expect(res.body.text).toBe('Comprar leche')
    expect(res.body.done).toBe(false)
    expect(res.body.userId).toBe(user.id)
  })

  it('persiste realmente en la base', async () => {
    user = await createUserAndLogin(app)
    const created = await createTask(app, user, 'Llamar al médico')

    const stored = await Task.findById(created._id)
    expect(stored).not.toBeNull()
    expect(stored.text).toBe('Llamar al médico')
    expect(String(stored.userId)).toBe(user.id)
  })

  it('devuelve 401 sin token', async () => {
    const res = await request(app).post('/tasks').send({ text: 'Sin credenciales' })
    expect(res.status).toBe(401)
  })

  it.each([
    ['sin text', {}],
    ['text vacío', { text: '' }],
    ['text null', { text: null }]
  ])('devuelve 400 %s', async (_label, body) => {
    user = await createUserAndLogin(app)
    const res = await user.auth(request(app).post('/tasks')).send(body)
    expect(res.status).toBe(400)
  })

  it('acepta unicode, acentos y emoji', async () => {
    user = await createUserAndLogin(app)
    const texto = 'Llamar a Ñoño 😀 — mañana a las 5'
    const res = await user.auth(request(app).post('/tasks')).send({ text: texto })

    expect(res.status).toBe(201)
    expect(res.body.text).toBe(texto)
  })

  it('rechaza un body que supere el límite de 10 KiB', async () => {
    user = await createUserAndLogin(app)
    const res = await user.auth(request(app).post('/tasks'))
      .send({ text: 'a'.repeat(11 * 1024) })

    expect(res.status).toBe(413)
  })

  // F1-006 CORREGIDO: un texto de solo espacios pasa el `if (!text)` porque la
  // cadena no es vacía, pero no es una tarea: es basura con forma de tarea.
  it('[F1-006 corregido] rechaza un texto de solo espacios', async () => {
    user = await createUserAndLogin(app)
    const res = await user.auth(request(app).post('/tasks')).send({ text: '   ' })

    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
  })

  it.each([
    ['tabulaciones y saltos', '\t\n  \n'],
    ['un número', 42],
    ['un objeto', { texto: 'no soy string' }],
    ['un array', ['tarea']],
    ['null explícito', null]
  ])('[F1-006 corregido] rechaza %s', async (_label, text) => {
    user = await createUserAndLogin(app)
    const res = await user.auth(request(app).post('/tasks')).send({ text })

    expect(res.status).toBe(400)
  })

  it('[F1-006 corregido] guarda el texto sin espacios de sobra', async () => {
    user = await createUserAndLogin(app)
    const res = await user.auth(request(app).post('/tasks')).send({ text: '  Comprar pan  ' })

    expect(res.status).toBe(201)
    expect(res.body.text).toBe('Comprar pan')
  })
})

describe('GET /tasks', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('devuelve solo las tareas del usuario autenticado', async () => {
    const userA = await createUserAndLogin(app)
    const userB = await createUserAndLogin(app)

    await createTask(app, userA, 'Tarea de A')
    await createTask(app, userB, 'Tarea de B')

    const res = await userA.auth(request(app).get('/tasks'))

    expect(res.status).toBe(200)
    expect(res.body.data).toHaveLength(1)
    expect(res.body.data[0].text).toBe('Tarea de A')
  })

  it('devuelve una lista vacía cuando el usuario no tiene tareas', async () => {
    const user = await createUserAndLogin(app)
    const res = await user.auth(request(app).get('/tasks'))

    expect(res.status).toBe(200)
    expect(res.body.data).toEqual([])
    expect(res.body.pageInfo.hasMore).toBe(false)
  })

  it('ordena de más nueva a más vieja', async () => {
    const user = await createUserAndLogin(app)
    await createTask(app, user, 'Primera')
    await createTask(app, user, 'Segunda')
    await createTask(app, user, 'Tercera')

    const res = await user.auth(request(app).get('/tasks'))

    expect(res.body.data.map((t) => t.text)).toEqual(['Tercera', 'Segunda', 'Primera'])
  })

  it('devuelve 401 sin token', async () => {
    const res = await request(app).get('/tasks')
    expect(res.status).toBe(401)
  })
})

// Regresión de F3-003: sin tope, esta ruta devolvía la colección entera
// (47 MB y 4,4 s de proceso ocupado a 250.000 tareas).
describe('GET /tasks — tope del servidor [F3-003]', () => {
  let app, user

  beforeAll(() => { app = buildApp() })

  // El sembrado va en beforeEach y no en beforeAll: el afterEach global vacía
  // las colecciones entre tests, así que un seed único sobreviviría solo al primero.
  beforeEach(async () => {
    user = await createUserAndLogin(app)

    // Sembrado directo: pasar por la API dispararía el limiter de escritura.
    const base = Date.now()
    await Task.collection.insertMany(
      Array.from({ length: 640 }, (_, i) => ({
        text: `tarea ${i}`,
        userId: new mongoose.Types.ObjectId(user.id),
        done: false,
        createdAt: new Date(base + i * 1000),
        updatedAt: new Date(base + i * 1000)
      }))
    )
  })

  it('devuelve como máximo 200 tareas por defecto', async () => {
    const res = await user.auth(request(app).get('/tasks'))

    expect(res.status).toBe(200)
    expect(res.body.data).toHaveLength(200)
    expect(res.body.pageInfo).toEqual({ limit: 200, hasMore: true })
  })

  it('respeta un limit menor pedido por el cliente', async () => {
    const res = await user.auth(request(app).get('/tasks?limit=50'))

    expect(res.body.data).toHaveLength(50)
    expect(res.body.pageInfo.limit).toBe(50)
  })

  it('el cliente NO puede superar el máximo del servidor', async () => {
    const res = await user.auth(request(app).get('/tasks?limit=5000'))

    expect(res.body.data).toHaveLength(500)
    expect(res.body.pageInfo.limit).toBe(500)
  })

  it.each([
    ['negativo', '-10'],
    ['cero', '0'],
    ['no numérico', 'muchas'],
    ['vacío', '']
  ])('cae al valor por defecto con limit %s', async (_label, value) => {
    const res = await user.auth(request(app).get(`/tasks?limit=${value}`))

    expect(res.body.pageInfo.limit).toBe(200)
    expect(res.body.data).toHaveLength(200)
  })

  it('informa hasMore=false cuando no quedan más tareas', async () => {
    const res = await user.auth(request(app).get('/tasks?limit=500'))
    expect(res.body.pageInfo.hasMore).toBe(true)

    const otro = await createUserAndLogin(app)
    await createTask(app, otro, 'Única')
    const pocas = await otro.auth(request(app).get('/tasks'))

    expect(pocas.body.pageInfo.hasMore).toBe(false)
  })
})

describe('GET /tasks/:id', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('devuelve la tarea propia', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user, 'Mi tarea')

    const res = await user.auth(request(app).get(`/tasks/${created._id}`))

    expect(res.status).toBe(200)
    expect(res.body.text).toBe('Mi tarea')
  })

  it('devuelve 400 con un ObjectId inválido', async () => {
    const user = await createUserAndLogin(app)
    const res = await user.auth(request(app).get('/tasks/no-es-un-object-id'))

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('ID inválido')
  })

  it('devuelve 404 con un ObjectId válido pero inexistente', async () => {
    const user = await createUserAndLogin(app)
    const inexistente = new mongoose.Types.ObjectId()

    const res = await user.auth(request(app).get(`/tasks/${inexistente}`))

    expect(res.status).toBe(404)
  })
})

describe('PATCH /tasks/:id', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('marca una tarea como completada', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user, 'Pendiente')

    const res = await user.auth(request(app).patch(`/tasks/${created._id}`)).send({ done: true })

    expect(res.status).toBe(200)
    expect(res.body.done).toBe(true)

    const stored = await Task.findById(created._id)
    expect(stored.done).toBe(true)
  })

  it('actualiza el texto', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user, 'Viejo')

    const res = await user.auth(request(app).patch(`/tasks/${created._id}`))
      .send({ text: 'Nuevo' })

    expect(res.status).toBe(200)
    expect(res.body.text).toBe('Nuevo')
  })

  it('devuelve 400 si no se envía ni done ni text', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user)

    const res = await user.auth(request(app).patch(`/tasks/${created._id}`)).send({})

    expect(res.status).toBe(400)
  })

  it('devuelve 400 si done no es booleano', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user)

    const res = await user.auth(request(app).patch(`/tasks/${created._id}`))
      .send({ done: 'sí' })

    expect(res.status).toBe(400)
  })

  it('devuelve 400 con un ObjectId inválido', async () => {
    const user = await createUserAndLogin(app)
    const res = await user.auth(request(app).patch('/tasks/abc')).send({ done: true })

    expect(res.status).toBe(400)
  })

  it('devuelve 404 con un ObjectId válido pero inexistente', async () => {
    const user = await createUserAndLogin(app)
    const res = await user.auth(request(app).patch(`/tasks/${new mongoose.Types.ObjectId()}`))
      .send({ done: true })

    expect(res.status).toBe(404)
  })

  it('no permite reasignar la tarea a otro usuario por mass assignment', async () => {
    const user = await createUserAndLogin(app)
    const otro = await createUserAndLogin(app)
    const created = await createTask(app, user)

    await user.auth(request(app).patch(`/tasks/${created._id}`))
      .send({ done: true, userId: otro.id })

    const stored = await Task.findById(created._id)
    expect(String(stored.userId)).toBe(user.id)
  })

  // F1-006 CORREGIDO: `findOneAndUpdate` corría sin `runValidators`, así que
  // persistía un texto nulo que contradice el `required: true` del schema. La
  // base terminaba con documentos que el propio modelo declara imposibles.
  it('[F1-006 corregido] rechaza text=null y no toca lo guardado', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user, 'Tenía texto')

    const res = await user.auth(request(app).patch(`/tasks/${created._id}`))
      .send({ text: null })

    expect(res.status).toBe(400)

    const stored = await Task.findById(created._id)
    expect(stored.text).toBe('Tenía texto')
  })

  it('[F1-006 corregido] rechaza actualizar a un texto de solo espacios', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user, 'Tenía texto')

    const res = await user.auth(request(app).patch(`/tasks/${created._id}`))
      .send({ text: '   ' })

    expect(res.status).toBe(400)

    const stored = await Task.findById(created._id)
    expect(stored.text).toBe('Tenía texto')
  })

  it('[F1-006 corregido] al actualizar también recorta los espacios', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user, 'Original')

    const res = await user.auth(request(app).patch(`/tasks/${created._id}`))
      .send({ text: '  Editada  ' })

    expect(res.status).toBe(200)
    expect(res.body.text).toBe('Editada')
  })
})

describe('DELETE /tasks/:id', () => {
  let app
  beforeAll(() => { app = buildApp() })

  it('borra la tarea propia y la saca de la base', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user)

    const res = await user.auth(request(app).delete(`/tasks/${created._id}`))

    expect(res.status).toBe(200)
    expect(await Task.findById(created._id)).toBeNull()
  })

  it('devuelve 400 con un ObjectId inválido', async () => {
    const user = await createUserAndLogin(app)
    const res = await user.auth(request(app).delete('/tasks/xyz'))

    expect(res.status).toBe(400)
  })

  it('devuelve 404 con un ObjectId válido pero inexistente', async () => {
    const user = await createUserAndLogin(app)
    const res = await user.auth(request(app).delete(`/tasks/${new mongoose.Types.ObjectId()}`))

    expect(res.status).toBe(404)
  })

  it('es no idempotente: el segundo borrado devuelve 404', async () => {
    const user = await createUserAndLogin(app)
    const created = await createTask(app, user)

    expect((await user.auth(request(app).delete(`/tasks/${created._id}`))).status).toBe(200)
    expect((await user.auth(request(app).delete(`/tasks/${created._id}`))).status).toBe(404)
  })
})

// Regresión de F2-003.
describe('Rate limiting de escrituras con los valores de producción [F2-003]', () => {
  it('corta en 429 tras 60 escrituras por minuto', async () => {
    const app = buildApp({ taskWriteLimit: PROD_TASK_WRITE_LIMIT })
    const user = await createUserAndLogin(app)
    const codes = []

    for (let i = 0; i < 65; i++) {
      const res = await user.auth(request(app).post('/tasks')).send({ text: `tarea ${i}` })
      codes.push(res.status)
    }

    expect(codes.filter((c) => c === 201).length).toBe(60)
    expect(codes.indexOf(429)).toBe(60)
  })

  it('no bloquea las lecturas mientras la escritura está limitada', async () => {
    const app = buildApp({ taskWriteLimit: { windowMs: 60_000, limit: 2 } })
    const user = await createUserAndLogin(app)

    await user.auth(request(app).post('/tasks')).send({ text: 'una' })
    await user.auth(request(app).post('/tasks')).send({ text: 'dos' })
    const bloqueada = await user.auth(request(app).post('/tasks')).send({ text: 'tres' })
    expect(bloqueada.status).toBe(429)

    const lectura = await user.auth(request(app).get('/tasks'))
    expect(lectura.status).toBe(200)
  })

  it('el límite es por usuario, no global', async () => {
    const app = buildApp({ taskWriteLimit: { windowMs: 60_000, limit: 2 } })
    const userA = await createUserAndLogin(app)
    const userB = await createUserAndLogin(app)

    await userA.auth(request(app).post('/tasks')).send({ text: 'a1' })
    await userA.auth(request(app).post('/tasks')).send({ text: 'a2' })
    expect((await userA.auth(request(app).post('/tasks')).send({ text: 'a3' })).status).toBe(429)

    // B no debe pagar el consumo de A.
    expect((await userB.auth(request(app).post('/tasks')).send({ text: 'b1' })).status).toBe(201)
  })
})
