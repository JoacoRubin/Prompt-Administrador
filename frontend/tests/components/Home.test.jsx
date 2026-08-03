import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { Home } from '../../src/pages/Home.jsx'
import { server, db, makeTask, API } from '../mocks/server.js'

class FakeSpeechRecognition {
  static instances = []
  constructor () {
    this.onresult = null
    this.onerror = null
    this.onnomatch = null
    this.onend = null
    this.started = 0
    FakeSpeechRecognition.instances.push(this)
  }
  start () { this.started += 1 }
  stop () { this.onend?.() }
  abort () {}
  emitResult (transcript) {
    const alternativas = [{ transcript }]
    alternativas.isFinal = true
    this.onresult?.({ results: [alternativas], resultIndex: 0 })
  }
  emitError (code) { this.onerror?.({ error: code }) }
  emitNoMatch () { this.onnomatch?.({}) }
  emitEnd () { this.onend?.() }
}

const enUnaHora = () => Math.floor(Date.now() / 1000) + 3600
const tokenValido = () => {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '')
  return `${b64({ alg: 'HS256' })}.${b64({ id: 'user-1', exp: enUnaHora() })}.firma`
}

const renderHome = () => render(<Home />, { wrapper: MemoryRouter })

describe('Home', () => {
  beforeEach(() => {
    localStorage.setItem('token', tokenValido())
    FakeSpeechRecognition.instances = []
    window.SpeechRecognition = FakeSpeechRecognition
  })

  afterEach(() => {
    delete window.SpeechRecognition
  })

  describe('carga inicial', () => {
    it('muestra las tareas que devuelve el servidor', async () => {
      db.seed([makeTask('Comprar pan'), makeTask('Llamar al médico')])

      renderHome()

      expect(await screen.findByText('Comprar pan')).toBeInTheDocument()
      expect(screen.getByText('Llamar al médico')).toBeInTheDocument()
    })

    it('muestra el estado vacío cuando no hay tareas', async () => {
      renderHome()

      expect(await screen.findByText(/No hay tareas aún/)).toBeInTheDocument()
    })

    it('muestra la cantidad de tareas en el encabezado', async () => {
      db.seed([makeTask('Una'), makeTask('Dos'), makeTask('Tres')])

      renderHome()

      expect(await screen.findByText('Tareas (3)')).toBeInTheDocument()
    })

    it('no deja la pantalla rota si el listado falla', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      server.use(http.get(`${API}/tasks`, () =>
        HttpResponse.json({ success: false, error: 'Boom' }, { status: 500 })))

      renderHome()

      expect(await screen.findByText(/No hay tareas aún/)).toBeInTheDocument()
    })
  })

  // Regresión de F3-003: el tope del servidor no debe truncar en silencio.
  describe('aviso de truncado [F3-003]', () => {
    it('avisa cuando el servidor informa que hay más tareas', async () => {
      server.use(http.get(`${API}/tasks`, () => HttpResponse.json({
        success: true,
        data: [makeTask('Una de muchas')],
        pageInfo: { limit: 200, hasMore: true }
      })))

      renderHome()

      expect(await screen.findByText(/Tenés más tareas guardadas/)).toBeInTheDocument()
    })

    it('no muestra el aviso cuando ya están todas', async () => {
      db.seed([makeTask('La única')])

      renderHome()

      await screen.findByText('La única')
      expect(screen.queryByText(/Tenés más tareas guardadas/)).not.toBeInTheDocument()
    })
  })

  describe('alta por texto', () => {
    it('crea una tarea y la muestra en la lista', async () => {
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await user.type(screen.getByPlaceholderText(/Escribe una nueva tarea/), 'Pagar la luz')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(await screen.findByText('Pagar la luz')).toBeInTheDocument()
    })

    it('limpia el input después de agregar', async () => {
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      const input = screen.getByPlaceholderText(/Escribe una nueva tarea/)
      await user.type(input, 'Pagar la luz')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))

      await waitFor(() => expect(input).toHaveValue(''))
    })

    it('no crea nada con texto vacío o de solo espacios', async () => {
      const user = userEvent.setup()
      let llamado = false
      server.use(http.post(`${API}/tasks`, () => {
        llamado = true
        return HttpResponse.json({}, { status: 201 })
      }))

      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await user.type(screen.getByPlaceholderText(/Escribe una nueva tarea/), '   ')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(llamado).toBe(false)
    })
  })

  describe('alta por voz', () => {
    it('crea la tarea dictada, ya normalizada', async () => {
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      const user = userEvent.setup()
      await user.click(screen.getByTitle('Iniciar grabación'))

      const rec = FakeSpeechRecognition.instances.at(-1)
      rec.emitResult('comprar leche')
      rec.emitEnd()

      expect(await screen.findByText('Comprar leche.')).toBeInTheDocument()
    })

    // El bug reportado: "hola cómo estás" creaba cuatro tareas fragmentadas
    // porque cada resultado del reconocedor disparaba su propio POST.
    it('un dictado partido en varios eventos crea UNA sola tarea', async () => {
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      const user = userEvent.setup()
      await user.click(screen.getByTitle('Iniciar grabación'))

      const rec = FakeSpeechRecognition.instances.at(-1)
      rec.emitResult('hola')
      rec.emitResult('cómo estás')
      rec.emitEnd()

      expect(await screen.findByText('Hola cómo estás.')).toBeInTheDocument()
      expect(screen.getByText('Tareas (1)')).toBeInTheDocument()
    })

    it('no crea nada hasta que el dictado termina', async () => {
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      const user = userEvent.setup()
      await user.click(screen.getByTitle('Iniciar grabación'))
      FakeSpeechRecognition.instances.at(-1).emitResult('comprar pan')

      await new Promise((r) => setTimeout(r, 50))
      expect(screen.getByText(/No hay tareas aún/)).toBeInTheDocument()
    })

    it('no repite una tarea idéntica dictada dos veces seguidas', async () => {
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      const user = userEvent.setup()
      const rec = FakeSpeechRecognition.instances.at(-1)

      await user.click(screen.getByTitle('Iniciar grabación'))
      rec.emitResult('comprar leche')
      rec.emitEnd()
      expect(await screen.findByText('Comprar leche.')).toBeInTheDocument()

      await user.click(screen.getByTitle('Iniciar grabación'))
      rec.emitResult('comprar leche')
      rec.emitEnd()

      await new Promise((r) => setTimeout(r, 50))
      expect(screen.getAllByText('Comprar leche.')).toHaveLength(1)
      expect(screen.getByText('Tareas (1)')).toBeInTheDocument()
    })

    it('el botón de micrófono cambia de estado al grabar', async () => {
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await user.click(screen.getByTitle('Iniciar grabación'))

      expect(await screen.findByTitle('Detener grabación')).toBeInTheDocument()
    })

    it('descarta un dictado demasiado corto', async () => {
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      const user = userEvent.setup()
      await user.click(screen.getByTitle('Iniciar grabación'))
      const rec = FakeSpeechRecognition.instances.at(-1)
      rec.emitResult('a')
      rec.emitEnd()

      await new Promise((r) => setTimeout(r, 50))
      expect(screen.getByText(/No hay tareas aún/)).toBeInTheDocument()
    })
  })

  // F1-020 CORREGIDO: antes estos fallos sólo llegaban a la consola. El usuario
  // apretaba el micrófono, no pasaba nada, y no había forma de saber por qué.
  describe('[F1-020 corregido] fallos del reconocimiento visibles', () => {
    const dictarConError = async (codigo) => {
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await user.click(screen.getByTitle('Iniciar grabación'))
      const rec = FakeSpeechRecognition.instances.at(-1)
      rec.emitError(codigo)
      rec.emitEnd()
      return user
    }

    it.each([
      ['not-allowed', /permiso/i],
      ['audio-capture', /micrófono/i],
      ['network', /conexión/i]
    ])('explica el error %s en pantalla', async (codigo, mensaje) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await dictarConError(codigo)

      const aviso = await screen.findByRole('alert')
      expect(aviso).toHaveTextContent(mensaje)
    })

    it('el aviso se puede cerrar', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const user = await dictarConError('network')
      await screen.findByRole('alert')

      await user.click(screen.getByRole('button', { name: /cerrar aviso/i }))

      await waitFor(() =>
        expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    })

    it('un dictado nuevo limpia el aviso anterior', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const user = await dictarConError('no-speech')
      await screen.findByRole('alert')

      await user.click(screen.getByTitle('Iniciar grabación'))

      await waitFor(() =>
        expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    })

    it('la app sigue usable: se puede escribir a mano tras el error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const user = await dictarConError('audio-capture')
      await screen.findByRole('alert')

      await user.type(screen.getByPlaceholderText(/Escribe una nueva tarea/), 'Escrita a mano')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(await screen.findByText('Escrita a mano')).toBeInTheDocument()
    })

    it('deshabilita el micrófono cuando el navegador no soporta dictado', async () => {
      delete window.SpeechRecognition
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      const boton = screen.getByTitle(/no soporta/i)
      expect(boton).toBeDisabled()
    })
  })

  // F1-019 CORREGIDO: antes un POST fallido sólo se logueaba. El usuario dictaba,
  // la tarea no aparecía, y no había ni aviso ni forma de recuperarla.
  describe('[F1-019 corregido] alta fallida con aviso y reintento', () => {
    const fallarPost = (veces = Infinity) => {
      let fallos = 0
      server.use(http.post(`${API}/tasks`, async ({ request }) => {
        if (fallos < veces) {
          fallos += 1
          return HttpResponse.json({ error: 'Boom' }, { status: 500 })
        }
        const { text } = await request.json()
        const task = makeTask(text)
        db.tasks.push(task)
        return HttpResponse.json(task, { status: 201 })
      }))
    }

    const dictar = async (user, texto) => {
      await user.click(screen.getByTitle('Iniciar grabación'))
      const rec = FakeSpeechRecognition.instances.at(-1)
      rec.emitResult(texto)
      rec.emitEnd()
    }

    it('avisa que la tarea dictada no se guardó, sin perder el texto', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      fallarPost()
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await dictar(user, 'comprar leche')

      const aviso = await screen.findByRole('alert')
      expect(aviso).toHaveTextContent(/no se pudo guardar/i)
      expect(aviso).toHaveTextContent('Comprar leche.')
    })

    it('reintentar guarda la tarea cuando el servidor se recupera', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      fallarPost(1)
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await dictar(user, 'comprar leche')
      await screen.findByRole('alert')

      await user.click(screen.getByRole('button', { name: /reintentar/i }))

      expect(await screen.findByText('Comprar leche.')).toBeInTheDocument()
      await waitFor(() =>
        expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    })

    // La red de deduplicación marca el texto ANTES del await. Si el fallo no
    // limpia esa marca, el reintento entra dentro de la ventana de 2 s, se
    // descarta en silencio y el botón le miente al usuario.
    it('el reintento inmediato NO lo descarta la deduplicación', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      fallarPost(1)
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await dictar(user, 'comprar leche')
      await screen.findByRole('alert')

      // Sin esperar a que venza DUPLICATE_WINDOW_MS.
      await user.click(screen.getByRole('button', { name: /reintentar/i }))

      expect(await screen.findByText('Comprar leche.')).toBeInTheDocument()
      expect(screen.getByText('Tareas (1)')).toBeInTheDocument()
    })

    it('descartar cierra el aviso sin crear la tarea', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      fallarPost()
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await dictar(user, 'comprar leche')
      await screen.findByRole('alert')

      await user.click(screen.getByRole('button', { name: /descartar/i }))

      await waitFor(() =>
        expect(screen.queryByRole('alert')).not.toBeInTheDocument())
      expect(screen.getByText(/No hay tareas aún/)).toBeInTheDocument()
    })

    it('también avisa cuando falla el alta escrita a mano', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      fallarPost()
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await user.type(screen.getByPlaceholderText(/Escribe una nueva tarea/), 'Pagar la luz')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))

      const aviso = await screen.findByRole('alert')
      expect(aviso).toHaveTextContent(/no se pudo guardar/i)
      expect(aviso).toHaveTextContent('Pagar la luz')
    })

    it('un alta exitosa posterior limpia el aviso', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      fallarPost(1)
      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await dictar(user, 'primera fallida')
      await screen.findByRole('alert')

      await dictar(user, 'segunda con red')

      expect(await screen.findByText('Segunda con red.')).toBeInTheDocument()
      await waitFor(() =>
        expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    })
  })

  // El otro medio de F1-019: entre que se dicta y que el servidor contesta no
  // pasaba NADA en pantalla. Con el timeout de 15 s de F3-007, el peor caso eran
  // 15 segundos de silencio antes del aviso.
  describe('[F1-019] estado de guardado en curso', () => {
    it('avisa mientras la tarea está viajando y deja de avisar al llegar', async () => {
      let responder
      server.use(http.post(`${API}/tasks`, async ({ request }) => {
        const { text } = await request.json()
        await new Promise((r) => { responder = r })
        return HttpResponse.json(makeTask(text), { status: 201 })
      }))

      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await user.type(screen.getByPlaceholderText(/Escribe una nueva tarea/), 'Pagar la luz')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))

      expect(await screen.findByRole('status')).toHaveTextContent(/guardando/i)

      responder()

      expect(await screen.findByText('Pagar la luz')).toBeInTheDocument()
      await waitFor(() =>
        expect(screen.queryByRole('status')).not.toBeInTheDocument())
    })

    it('el aviso de guardado desaparece también cuando el alta falla', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      server.use(http.post(`${API}/tasks`, () =>
        HttpResponse.json({ error: 'Boom' }, { status: 500 })))

      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      await user.type(screen.getByPlaceholderText(/Escribe una nueva tarea/), 'Pagar la luz')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))

      await screen.findByRole('alert')
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })
  })

  // Los dos avisos son independientes y pueden coexistir: son problemas
  // distintos. Lo que no puede pasar es que sean indistinguibles.
  describe('[F1-019][F1-020] los dos avisos conviven sin ambigüedad', () => {
    it('cada aviso tiene su propio nombre accesible', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      server.use(http.post(`${API}/tasks`, () =>
        HttpResponse.json({ error: 'Boom' }, { status: 500 })))

      const user = userEvent.setup()
      renderHome()
      await screen.findByText(/No hay tareas aún/)

      // 1) Alta fallida.
      await user.type(screen.getByPlaceholderText(/Escribe una nueva tarea/), 'Pagar la luz')
      await user.click(screen.getByRole('button', { name: 'Agregar' }))
      await screen.findByRole('alert', { name: /tarea no guardada/i })

      // 2) Y encima, un fallo del micrófono.
      await user.click(screen.getByTitle('Iniciar grabación'))
      const rec = FakeSpeechRecognition.instances.at(-1)
      rec.emitError('network')
      rec.emitEnd()

      expect(await screen.findByRole('alert', { name: /dictado/i }))
        .toHaveTextContent(/conexión/i)
      expect(screen.getByRole('alert', { name: /tarea no guardada/i }))
        .toHaveTextContent('Pagar la luz')
      expect(screen.getAllByRole('alert')).toHaveLength(2)
    })
  })

  describe('completar, editar y borrar', () => {
    it('marca una tarea como completada', async () => {
      const user = userEvent.setup()
      db.seed([makeTask('Pendiente')])
      renderHome()
      await screen.findByText('Pendiente')

      await user.click(screen.getByTitle('Marcar como completada'))

      expect(await screen.findByTitle('Marcar como pendiente')).toBeInTheDocument()
    })

    it('borra una tarea individual', async () => {
      const user = userEvent.setup()
      db.seed([makeTask('Se va'), makeTask('Se queda')])
      renderHome()
      await screen.findByText('Se va')

      const tarjeta = screen.getByText('Se va').closest('.task-card')
      await user.click(within(tarjeta).getByTitle('Eliminar tarea'))

      await waitFor(() => expect(screen.queryByText('Se va')).not.toBeInTheDocument())
      expect(screen.getByText('Se queda')).toBeInTheDocument()
    })

    it('edita el texto de una tarea', async () => {
      const user = userEvent.setup()
      db.seed([makeTask('Texto viejo')])
      renderHome()
      await screen.findByText('Texto viejo')

      await user.click(screen.getByTitle('Editar tarea'))
      const input = screen.getByDisplayValue('Texto viejo')
      await user.clear(input)
      await user.type(input, 'Texto nuevo{Enter}')

      expect(await screen.findByText('Texto nuevo')).toBeInTheDocument()
    })
  })

  // Regresión de F1-003: antes, si un DELETE fallaba a mitad, el estado no se
  // reconciliaba y quedaban visibles tareas ya borradas.
  describe('borrado masivo [F1-003]', () => {
    const abrirModalYConfirmar = async (user) => {
      await user.click(screen.getByRole('button', { name: 'Eliminar Todas' }))
      const modal = document.querySelector('.modal-content')
      await user.click(within(modal).getByRole('button', { name: 'Eliminar Todas' }))
    }

    it('borra todas cuando el servidor responde bien', async () => {
      const user = userEvent.setup()
      db.seed([makeTask('Una'), makeTask('Dos'), makeTask('Tres')])
      renderHome()
      await screen.findByText('Una')

      await abrirModalYConfirmar(user)

      expect(await screen.findByText(/No hay tareas aún/)).toBeInTheDocument()
    })

    it('ante un fallo parcial conserva SOLO las que no se pudieron borrar', async () => {
      const user = userEvent.setup()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(window, 'alert').mockImplementation(() => {})

      const tareas = [makeTask('Se borra'), makeTask('Falla'), makeTask('Se borra también')]
      db.seed(tareas)
      const idQueFalla = tareas[1]._id

      server.use(http.delete(`${API}/tasks/:id`, ({ params }) => {
        if (params.id === idQueFalla) {
          return HttpResponse.json({ success: false, error: 'Boom' }, { status: 500 })
        }
        return HttpResponse.json({ success: true, data: { id: params.id } })
      }))

      renderHome()
      await screen.findByText('Se borra')

      await abrirModalYConfirmar(user)

      // La que falló sigue visible; las otras desaparecen.
      expect(await screen.findByText('Falla')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('Se borra')).not.toBeInTheDocument())
      expect(screen.queryByText('Se borra también')).not.toBeInTheDocument()
    })

    it('avisa al usuario cuántas no se pudieron borrar', async () => {
      const user = userEvent.setup()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const alerta = vi.spyOn(window, 'alert').mockImplementation(() => {})

      db.seed([makeTask('Una'), makeTask('Dos')])
      server.use(http.delete(`${API}/tasks/:id`, () =>
        HttpResponse.json({ success: false }, { status: 500 })))

      renderHome()
      await screen.findByText('Una')

      await abrirModalYConfirmar(user)

      await waitFor(() => expect(alerta).toHaveBeenCalled())
      expect(alerta.mock.calls[0][0]).toMatch(/No se pudieron eliminar 2 de 2/)
    })

    it('se puede cancelar sin borrar nada', async () => {
      const user = userEvent.setup()
      db.seed([makeTask('Intacta')])
      renderHome()
      await screen.findByText('Intacta')

      await user.click(screen.getByRole('button', { name: 'Eliminar Todas' }))
      await user.click(screen.getByRole('button', { name: 'Cancelar' }))

      expect(screen.getByText('Intacta')).toBeInTheDocument()
    })
  })
})
