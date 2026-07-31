// Autorización a nivel objeto. Es la falla número uno en apps de administración:
// el endpoint autentica correctamente y después opera sobre un recurso ajeno
// solo porque el atacante conoce (o adivina) su ID.
//
// Regla: hay un test por CADA ruta que recibe un ID.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import request from 'supertest'
import { Task } from '../../src/models/tasks.model.js'
import { buildApp, createUserAndLogin, createTask } from '../helpers.js'

describe('IDOR en /tasks/:id', () => {
  let app, victima, atacante, tareaDeLaVictima

  beforeAll(() => { app = buildApp() })

  beforeEach(async () => {
    victima = await createUserAndLogin(app)
    atacante = await createUserAndLogin(app)
    tareaDeLaVictima = await createTask(app, victima, 'Dato confidencial de la víctima')
  })

  it('GET — el atacante no puede leer la tarea ajena', async () => {
    const res = await atacante.auth(request(app).get(`/tasks/${tareaDeLaVictima._id}`))

    expect(res.status).toBe(404)
    expect(JSON.stringify(res.body)).not.toContain('Dato confidencial')
  })

  it('PATCH — el atacante no puede modificar la tarea ajena', async () => {
    const res = await atacante.auth(request(app).patch(`/tasks/${tareaDeLaVictima._id}`))
      .send({ text: 'Texto inyectado por el atacante', done: true })

    expect(res.status).toBe(404)

    const sinTocar = await Task.findById(tareaDeLaVictima._id)
    expect(sinTocar.text).toBe('Dato confidencial de la víctima')
    expect(sinTocar.done).toBe(false)
  })

  it('DELETE — el atacante no puede borrar la tarea ajena', async () => {
    const res = await atacante.auth(request(app).delete(`/tasks/${tareaDeLaVictima._id}`))

    expect(res.status).toBe(404)
    expect(await Task.findById(tareaDeLaVictima._id)).not.toBeNull()
  })

  it('la tarea ajena tampoco aparece en el listado del atacante', async () => {
    const res = await atacante.auth(request(app).get('/tasks'))

    expect(res.body.data).toEqual([])
  })

  it('responde 404 y no 403: no confirma que el recurso exista', async () => {
    const ajena = await atacante.auth(request(app).get(`/tasks/${tareaDeLaVictima._id}`))
    const inexistente = await atacante.auth(
      request(app).get('/tasks/000000000000000000000000')
    )

    expect(ajena.status).toBe(inexistente.status)
    expect(ajena.body.error).toBe(inexistente.body.error)
  })

  it('la víctima sigue accediendo a lo suyo con normalidad', async () => {
    const res = await victima.auth(request(app).get(`/tasks/${tareaDeLaVictima._id}`))

    expect(res.status).toBe(200)
    expect(res.body.text).toBe('Dato confidencial de la víctima')
  })

  it('no se puede suplantar identidad mandando userId en el body', async () => {
    const res = await atacante.auth(request(app).patch(`/tasks/${tareaDeLaVictima._id}`))
      .send({ done: true, userId: victima.id })

    expect(res.status).toBe(404)
  })

  it('un token válido de otro usuario no sirve para operar sobre la tarea', async () => {
    // Mismo recurso, dos identidades: solo la dueña opera.
    const conAtacante = await atacante.auth(
      request(app).patch(`/tasks/${tareaDeLaVictima._id}`)
    ).send({ done: true })
    const conVictima = await victima.auth(
      request(app).patch(`/tasks/${tareaDeLaVictima._id}`)
    ).send({ done: true })

    expect(conAtacante.status).toBe(404)
    expect(conVictima.status).toBe(200)
  })
})
