// Contrato de errores de la API: F1-004 y F1-005.
//
// La API declara que responde JSON. Antes rompía esa promesa justo cuando más
// importa —cuando algo salió mal— y de dos formas distintas:
//
//   F1-004: sin body, `const { text } = req.body` explotaba con un TypeError y
//           salía un 500, como si el servidor tuviera la culpa de una petición
//           mal armada por el cliente.
//   F1-005: con un JSON malformado, el handler por defecto de Express devolvía
//           una página HTML. Un cliente que hace `response.json()` recibe un
//           error de parseo y nunca se entera del problema real.
import { describe, it, expect, beforeAll } from 'vitest'
import request from 'supertest'
import { buildApp, createUserAndLogin } from '../helpers.js'

describe('Contrato de errores de la API [F1-004][F1-005]', () => {
  let app

  beforeAll(() => { app = buildApp() })

  describe('body ausente [F1-004]', () => {
    it('responde 400, no 500: la petición es del cliente, no una falla del servidor', async () => {
      const user = await createUserAndLogin(app)

      const res = await user.auth(request(app).post('/tasks'))

      expect(res.status).toBe(400)
      expect(res.status).not.toBe(500)
    })

    it('responde JSON con la forma de siempre', async () => {
      const user = await createUserAndLogin(app)

      const res = await user.auth(request(app).post('/tasks'))

      expect(res.headers['content-type']).toMatch(/application\/json/)
      expect(res.body.success).toBe(false)
      expect(typeof res.body.error).toBe('string')
    })

    it('tampoco explota en PATCH', async () => {
      const user = await createUserAndLogin(app)

      const res = await user.auth(
        request(app).patch('/tasks/507f1f77bcf86cd799439011')
      )

      expect(res.status).toBe(400)
      expect(res.headers['content-type']).toMatch(/application\/json/)
    })
  })

  describe('JSON malformado [F1-005]', () => {
    const enviarBasura = (peticion) =>
      peticion.set('Content-Type', 'application/json').send('{"text": "sin cerrar')

    it('responde JSON, no HTML', async () => {
      const user = await createUserAndLogin(app)

      const res = await enviarBasura(user.auth(request(app).post('/tasks')))

      expect(res.headers['content-type']).toMatch(/application\/json/)
      expect(res.text).not.toMatch(/<html|<!DOCTYPE/i)
    })

    it('responde 400 con la forma de error de siempre', async () => {
      const user = await createUserAndLogin(app)

      const res = await enviarBasura(user.auth(request(app).post('/tasks')))

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(typeof res.body.error).toBe('string')
    })

    // El mensaje de parseo puede incluir un fragmento del cuerpo recibido. Si
    // alguien mandó una credencial dentro de un JSON roto, devolvérsela en el
    // error la deja escrita en logs y en la consola del navegador.
    it('no devuelve el cuerpo recibido dentro del mensaje de error', async () => {
      const user = await createUserAndLogin(app)

      const res = await user.auth(request(app).post('/tasks'))
        .set('Content-Type', 'application/json')
        .send('{"password": "hunter2-no-deberia-volver"')

      expect(res.body.error).not.toMatch(/hunter2/)
    })
  })

  describe('lo que ya funcionaba sigue igual', () => {
    it('un body válido crea la tarea', async () => {
      const user = await createUserAndLogin(app)

      const res = await user.auth(request(app).post('/tasks')).send({ text: 'Sigo andando' })

      expect(res.status).toBe(201)
      expect(res.body.text).toBe('Sigo andando')
    })

    it('un body vacío pero válido sigue dando 400 del validador', async () => {
      const user = await createUserAndLogin(app)

      const res = await user.auth(request(app).post('/tasks')).send({})

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
    })
  })
})
