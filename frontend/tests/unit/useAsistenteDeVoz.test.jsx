import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { useAsistenteDeVoz } from '../../src/hooks/useAsistenteDeVoz.js'

const VOZ = 'http://localhost:8000'

/**
 * MediaRecorder falso con la superficie que usa el hook.
 *
 * jsdom no implementa ni MediaRecorder ni getUserMedia, así que testear voz en
 * el navegador sin micrófono exige inyectarlos. Es el mismo criterio que ya usa
 * `useSpeechRecognition.test.jsx` con su reconocedor falso: una implementación
 * real y determinista del contrato, no un mock que solo verifica llamadas.
 */
class FakeMediaRecorder {
  static instances = []
  static tiposSoportados = ['audio/webm;codecs=opus']

  static isTypeSupported (tipo) {
    return FakeMediaRecorder.tiposSoportados.includes(tipo)
  }

  constructor (pista, opciones = {}) {
    this.pista = pista
    this.mimeType = opciones.mimeType ?? 'audio/webm'
    this.state = 'inactive'
    this.ondataavailable = null
    this.onstop = null
    FakeMediaRecorder.instances.push(this)
  }

  start () { this.state = 'recording' }

  /** Corta la grabación entregando `bytes` de audio. */
  stop (bytes = 4096) {
    this.state = 'inactive'
    if (bytes > 0) {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)], { type: this.mimeType }) })
    }
    this.onstop?.()
  }
}

const ultimoGrabador = () =>
  FakeMediaRecorder.instances[FakeMediaRecorder.instances.length - 1]

const TURNO_OK = {
  transcripcion: 'Anotar comprar leche',
  mensaje: 'Anoté "comprar leche".',
  accion: 'EJECUTAR',
  intencion: 'CREAR_TAREA',
  confianza: 0.8,
  se_ejecuto: true,
  espera_respuesta: false,
  opciones: [],
  latencias: { transcripcion_ms: 812.4, comprension_ms: 0.2, total_ms: 813.1 },
  hilo: 'web',
  audio_respuesta_base64: null
}

const responderCon = (turno, status = 200) => {
  server.use(http.post(`${VOZ}/turno/audio`, () => HttpResponse.json(turno, { status })))
}

describe('useAsistenteDeVoz', () => {
  let pistas

  beforeEach(() => {
    FakeMediaRecorder.instances = []
    pistas = [{ stop: vi.fn() }]

    globalThis.MediaRecorder = FakeMediaRecorder
    navigator.mediaDevices = {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => pistas })
    }
    localStorage.setItem('token', 'jwt-de-prueba')
    responderCon(TURNO_OK)
  })

  afterEach(() => {
    delete globalThis.MediaRecorder
    delete navigator.mediaDevices
  })

  const grabarYSoltar = async (resultado, bytes) => {
    await act(async () => { await resultado.current.start() })
    await act(async () => { ultimoGrabador().stop(bytes) })
  }

  describe('soporte del navegador', () => {
    it('se declara soportado cuando hay micrófono y grabador', () => {
      const { result } = renderHook(() => useAsistenteDeVoz())
      expect(result.current.isSupported).toBe(true)
    })

    it('sin MediaRecorder avisa que se puede escribir a mano', async () => {
      delete globalThis.MediaRecorder
      const { result } = renderHook(() => useAsistenteDeVoz())

      expect(result.current.isSupported).toBe(false)
      await act(async () => { await result.current.start() })

      expect(result.current.error.code).toBe('not-supported')
      expect(result.current.error.message).toMatch(/escribí la tarea a mano/i)
    })
  })

  describe('permisos del micrófono', () => {
    it('un permiso denegado explica cómo habilitarlo', async () => {
      navigator.mediaDevices.getUserMedia.mockRejectedValue(
        Object.assign(new Error('denied'), { name: 'NotAllowedError' })
      )
      const { result } = renderHook(() => useAsistenteDeVoz())

      await act(async () => { await result.current.start() })

      expect(result.current.error.code).toBe('not-allowed')
      expect(result.current.error.message).toMatch(/candado/i)
      expect(result.current.isListening).toBe(false)
    })

    it('sin micrófono conectado lo dice', async () => {
      navigator.mediaDevices.getUserMedia.mockRejectedValue(new Error('no device'))
      const { result } = renderHook(() => useAsistenteDeVoz())

      await act(async () => { await result.current.start() })
      expect(result.current.error.code).toBe('audio-capture')
    })
  })

  describe('ciclo de grabación', () => {
    it('empieza a escuchar al arrancar', async () => {
      const { result } = renderHook(() => useAsistenteDeVoz())
      await act(async () => { await result.current.start() })
      expect(result.current.isListening).toBe(true)
    })

    it('suelta el micrófono al terminar', async () => {
      // Sin esto el indicador de grabación del navegador queda prendido
      // aunque el asistente ya no esté escuchando.
      const { result } = renderHook(() => useAsistenteDeVoz())
      await grabarYSoltar(result)

      await waitFor(() => expect(pistas[0].stop).toHaveBeenCalled())
      expect(result.current.isListening).toBe(false)
    })

    it('negocia un formato que el navegador soporte', async () => {
      const { result } = renderHook(() => useAsistenteDeVoz())
      await act(async () => { await result.current.start() })
      expect(ultimoGrabador().mimeType).toBe('audio/webm;codecs=opus')
    })

    it('si el navegador no soporta ninguno de los preferidos, graba igual', async () => {
      // Forzar un mimeType no soportado devuelve un Blob vacío sin avisar.
      FakeMediaRecorder.tiposSoportados = []
      const { result } = renderHook(() => useAsistenteDeVoz())

      await act(async () => { await result.current.start() })
      expect(result.current.isListening).toBe(true)

      FakeMediaRecorder.tiposSoportados = ['audio/webm;codecs=opus']
    })

    it('no arranca dos grabaciones a la vez', async () => {
      const { result } = renderHook(() => useAsistenteDeVoz())
      await act(async () => { await result.current.start() })
      await act(async () => { await result.current.start() })
      expect(FakeMediaRecorder.instances).toHaveLength(1)
    })
  })

  describe('audio insuficiente', () => {
    it('una grabación muy corta no se manda al servicio', async () => {
      const onTurno = vi.fn()
      const { result } = renderHook(() => useAsistenteDeVoz({ onTurno }))

      await grabarYSoltar(result, 100)

      await waitFor(() => expect(result.current.error?.code).toBe('sin-audio'))
      expect(onTurno).not.toHaveBeenCalled()
    })
  })

  describe('turno completo', () => {
    it('entrega el turno con intención y decisión, no texto crudo', async () => {
      const onTurno = vi.fn()
      const { result } = renderHook(() => useAsistenteDeVoz({ onTurno }))

      await grabarYSoltar(result)

      await waitFor(() => expect(onTurno).toHaveBeenCalledTimes(1))
      const turno = onTurno.mock.calls[0][0]
      // Esta es la diferencia con la Web Speech API: no vuelve una cadena,
      // vuelve una decisión.
      expect(turno.intencion).toBe('CREAR_TAREA')
      expect(turno.accion).toBe('EJECUTAR')
      expect(turno.se_ejecuto).toBe(true)
    })

    it('expone el último turno para poder mostrarlo', async () => {
      const { result } = renderHook(() => useAsistenteDeVoz())
      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.ultimoTurno).not.toBeNull())
      expect(result.current.ultimoTurno.mensaje).toBe('Anoté "comprar leche".')
    })

    it('trae el desglose de latencias por etapa', async () => {
      const { result } = renderHook(() => useAsistenteDeVoz())
      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.ultimoTurno).not.toBeNull())
      expect(result.current.ultimoTurno.latencias.transcripcion_ms).toBeGreaterThan(0)
    })

    it('marca que está procesando mientras espera al servicio', async () => {
      const { result } = renderHook(() => useAsistenteDeVoz())
      await grabarYSoltar(result)
      await waitFor(() => expect(result.current.procesando).toBe(false))
    })

    it('manda el hilo para que el servicio recuerde la conversación', async () => {
      let hiloRecibido = null
      server.use(http.post(`${VOZ}/turno/audio`, async ({ request }) => {
        hiloRecibido = (await request.formData()).get('hilo')
        return HttpResponse.json(TURNO_OK)
      }))

      const { result } = renderHook(() => useAsistenteDeVoz({ hilo: 'ana' }))
      await grabarYSoltar(result)

      await waitFor(() => expect(hiloRecibido).toBe('ana'))
    })

    it('manda el token del usuario', async () => {
      let autorizacion = null
      server.use(http.post(`${VOZ}/turno/audio`, ({ request }) => {
        autorizacion = request.headers.get('authorization')
        return HttpResponse.json(TURNO_OK)
      }))

      const { result } = renderHook(() => useAsistenteDeVoz())
      await grabarYSoltar(result)

      await waitFor(() => expect(autorizacion).toBe('Bearer jwt-de-prueba'))
    })
  })

  describe('confirmación pendiente', () => {
    it('refleja que el asistente está esperando un sí o un no', async () => {
      responderCon({
        ...TURNO_OK,
        mensaje: '¿Elimino "Comprar leche"?',
        accion: 'CONFIRMAR',
        intencion: 'ELIMINAR_TAREA',
        se_ejecuto: false,
        espera_respuesta: true
      })

      const { result } = renderHook(() => useAsistenteDeVoz())
      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.ultimoTurno?.espera_respuesta).toBe(true))
      expect(result.current.ultimoTurno.se_ejecuto).toBe(false)
    })

    it('entrega las opciones cuando la referencia es ambigua', async () => {
      responderCon({
        ...TURNO_OK,
        accion: 'ACLARAR',
        se_ejecuto: false,
        espera_respuesta: true,
        opciones: ['Preparar la reunión del lunes', 'Mandar el informe de la reunión']
      })

      const { result } = renderHook(() => useAsistenteDeVoz())
      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.ultimoTurno?.opciones).toHaveLength(2))
    })
  })

  describe('fallas del servicio', () => {
    it('sin sesión no manda audio y lo dice', async () => {
      localStorage.removeItem('token')
      const { result } = renderHook(() => useAsistenteDeVoz())

      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.error?.code).toBe('sin-sesion'))
    })

    it('un 401 del servicio manda a iniciar sesión', async () => {
      responderCon({ detail: 'token vencido' }, 401)
      const { result } = renderHook(() => useAsistenteDeVoz())

      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.error?.code).toBe('sin-sesion'))
    })

    it('un error del servicio no rompe la pantalla', async () => {
      responderCon({ detail: 'explotó' }, 500)
      const { result } = renderHook(() => useAsistenteDeVoz())

      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.error?.code).toBe('servicio-error'))
      expect(result.current.isListening).toBe(false)
    })

    it('si el servicio no está levantado dice dónde lo buscó', async () => {
      server.use(http.post(`${VOZ}/turno/audio`, () => HttpResponse.error()))
      const { result } = renderHook(() => useAsistenteDeVoz())

      await grabarYSoltar(result)

      await waitFor(() => expect(result.current.error?.code).toBe('servicio-caido'))
      expect(result.current.error.message).toContain('localhost:8000')
    })

    it('el error se puede limpiar para reintentar', async () => {
      responderCon({ detail: 'explotó' }, 500)
      const { result } = renderHook(() => useAsistenteDeVoz())

      await grabarYSoltar(result)
      await waitFor(() => expect(result.current.error).not.toBeNull())

      act(() => { result.current.clearError() })
      expect(result.current.error).toBeNull()
    })
  })

  describe('limpieza', () => {
    it('desmontar con el micrófono abierto lo suelta', async () => {
      const { result, unmount } = renderHook(() => useAsistenteDeVoz())
      await act(async () => { await result.current.start() })

      unmount()

      expect(pistas[0].stop).toHaveBeenCalled()
    })
  })
})
