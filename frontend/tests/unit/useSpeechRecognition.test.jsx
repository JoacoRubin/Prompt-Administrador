import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useSpeechRecognition } from '../../src/hooks/useSpeechRecognition.js'

/**
 * Reconocedor falso con la superficie que usa el hook. Permite emitir
 * resultados, errores y fin de sesión desde el test.
 */
class FakeSpeechRecognition {
  static instances = []

  constructor () {
    this.lang = null
    this.continuous = false
    this.interimResults = false
    this.onresult = null
    this.onerror = null
    this.onnomatch = null
    this.onend = null
    this.started = 0
    this.stopped = 0
    this.aborted = 0
    FakeSpeechRecognition.instances.push(this)
  }

  start () { this.started += 1 }
  stop () { this.stopped += 1 }
  abort () { this.aborted += 1 }

  /** @param {Array<{transcript: string, isFinal?: boolean}>} results */
  emitResult (results) {
    const list = results.map((r) => {
      const alternativas = [{ transcript: r.transcript }]
      alternativas.isFinal = r.isFinal ?? true
      return alternativas
    })
    list.forEach((entry, i) => { entry.isFinal = results[i].isFinal ?? true })
    this.onresult?.({ results: list, resultIndex: 0 })
  }

  emitError (code) { this.onerror?.({ error: code }) }
  emitNoMatch () { this.onnomatch?.({}) }
  emitEnd () { this.onend?.() }
}

const ultimaInstancia = () =>
  FakeSpeechRecognition.instances[FakeSpeechRecognition.instances.length - 1]

describe('useSpeechRecognition', () => {
  let onResult

  beforeEach(() => {
    FakeSpeechRecognition.instances = []
    window.SpeechRecognition = FakeSpeechRecognition
    onResult = vi.fn()
  })

  afterEach(() => {
    delete window.SpeechRecognition
    delete window.webkitSpeechRecognition
  })

  describe('soporte del navegador', () => {
    it('reporta soporte cuando la API existe', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      expect(result.current.isSupported).toBe(true)
    })

    it('reporta falta de soporte cuando la API no existe', () => {
      delete window.SpeechRecognition
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      expect(result.current.isSupported).toBe(false)
    })

    it('acepta el prefijo webkit', () => {
      delete window.SpeechRecognition
      window.webkitSpeechRecognition = FakeSpeechRecognition

      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      expect(result.current.isSupported).toBe(true)
    })

    it('no explota al llamar start sin soporte', () => {
      delete window.SpeechRecognition
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      expect(() => act(() => result.current.start())).not.toThrow()
      expect(result.current.isListening).toBe(false)
    })
  })

  describe('configuración', () => {
    it('usa el idioma recibido', () => {
      renderHook(() => useSpeechRecognition({ onResult, lang: 'en-US' }))
      expect(ultimaInstancia().lang).toBe('en-US')
    })

    it('usa es-AR por defecto', () => {
      renderHook(() => useSpeechRecognition({ onResult }))
      expect(ultimaInstancia().lang).toBe('es-AR')
    })

    it('configura reconocimiento continuo sin resultados intermedios', () => {
      renderHook(() => useSpeechRecognition({ onResult }))
      const rec = ultimaInstancia()

      expect(rec.continuous).toBe(true)
      expect(rec.interimResults).toBe(false)
    })
  })

  describe('ciclo de escucha', () => {
    it('arranca en estado no escuchando', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      expect(result.current.isListening).toBe(false)
    })

    it('start pone isListening en true e inicia el reconocedor', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())

      expect(result.current.isListening).toBe(true)
      expect(ultimaInstancia().started).toBe(1)
    })

    it('no arranca dos veces si ya está escuchando', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => result.current.start())

      expect(ultimaInstancia().started).toBe(1)
    })

    it('stop detiene el reconocedor', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => result.current.stop())

      expect(result.current.isListening).toBe(false)
      expect(ultimaInstancia().stopped).toBe(1)
    })

    it('toggle alterna entre arrancar y detener', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.toggle())
      expect(result.current.isListening).toBe(true)

      act(() => result.current.toggle())
      expect(result.current.isListening).toBe(false)
    })

    it('deja de escuchar cuando el reconocedor termina solo', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitEnd())

      expect(result.current.isListening).toBe(false)
    })

    it('deja de escuchar y no rompe ante un error del reconocedor', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      vi.spyOn(console, 'error').mockImplementation(() => {})

      act(() => result.current.start())
      act(() => ultimaInstancia().emitError('not-allowed'))

      expect(result.current.isListening).toBe(false)
      expect(onResult).not.toHaveBeenCalled()
    })

    it.each(['not-allowed', 'audio-capture', 'network', 'aborted', 'no-speech'])(
      'sobrevive al error %s del proveedor',
      (codigo) => {
        const { result } = renderHook(() => useSpeechRecognition({ onResult }))
        vi.spyOn(console, 'error').mockImplementation(() => {})

        act(() => result.current.start())
        expect(() => act(() => ultimaInstancia().emitError(codigo))).not.toThrow()
        expect(result.current.isListening).toBe(false)
      }
    )

    it('no queda escuchando si start() lanza', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(ultimaInstancia(), 'start').mockImplementation(() => {
        throw new Error('InvalidStateError')
      })

      act(() => result.current.start())

      expect(result.current.isListening).toBe(false)
    })
  })

  // La app NO tiene un parser de comandos: Web Speech se usa como dictado y el
  // texto se normaliza mínimamente. Se testea lo que existe, no lo que sería
  // deseable que existiera.
  describe('normalización de la transcripción', () => {
    // Un dictado completo = emitir el resultado Y terminar la sesión. El texto
    // se entrega al final, no en cada evento.
    const dictar = (transcript) => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript }]))
      act(() => ultimaInstancia().emitEnd())
      return onResult.mock.calls[0]?.[0]
    }

    it.each([
      ['comprar leche', 'Comprar leche.'],
      ['COMPRAR LECHE', 'Comprar leche.'],
      ['Comprar Leche', 'Comprar leche.'],
      ['  comprar leche  ', 'Comprar leche.'],
      ['ya termina.', 'Ya termina.'],
      ['llamar a josé', 'Llamar a josé.'],
      ['mañana a las cinco', 'Mañana a las cinco.']
    ])('normaliza %s a %s', (entrada, esperado) => {
      expect(dictar(entrada)).toBe(esperado)
    })

    it.each([
      ['vacío', ''],
      ['solo espacios', '   '],
      ['un solo carácter', 'a'],
      ['un carácter con espacios', ' b ']
    ])('descarta una transcripción %s', (_label, transcript) => {
      dictar(transcript)
      expect(onResult).not.toHaveBeenCalled()
    })

    it('acepta exactamente dos caracteres', () => {
      expect(dictar('ok')).toBe('Ok.')
    })

    it('preserva emoji y acentos', () => {
      expect(dictar('llamar a ñoño 😀')).toBe('Llamar a ñoño 😀.')
    })

    it('no rompe con una transcripción muy larga', () => {
      const largo = 'palabra '.repeat(2000).trim()
      const salida = dictar(largo)

      expect(salida.startsWith('Palabra')).toBe(true)
      expect(salida.endsWith('.')).toBe(true)
    })

    it('NO interpreta números dictados como palabras: los deja literales', () => {
      // Documenta la ausencia de parser, registrada desde la Fase 0.
      expect(dictar('comprar dos kilos de pan')).toBe('Comprar dos kilos de pan.')
    })

    it('NO resuelve sinónimos ni comandos: el texto se guarda tal cual', () => {
      expect(dictar('agendá una reunión')).toBe('Agendá una reunión.')
    })
  })

  describe('entrega de resultados', () => {
    it('entrega el texto al terminar la sesión, no en cada evento', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript: 'comprar pan' }]))

      // Todavía nada: la sesión sigue abierta y puede llegar más texto.
      expect(onResult).not.toHaveBeenCalled()

      act(() => ultimaInstancia().emitEnd())

      expect(onResult).toHaveBeenCalledTimes(1)
      expect(onResult).toHaveBeenCalledWith('Comprar pan.', expect.anything())
    })

    // ESTE es el bug reportado. Con continuous = true, Web Speech emite varios
    // resultados FINALES por dictado, uno por segmento. Antes cada evento creaba
    // su propia tarea: decir "hola cómo estás" generaba cuatro tareas rotas.
    it('un dictado partido en varios eventos crea UNA sola tarea', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript: 'hola' }]))
      act(() => ultimaInstancia().emitResult([{ transcript: 'cómo estás' }]))
      act(() => ultimaInstancia().emitEnd())

      expect(onResult).toHaveBeenCalledTimes(1)
      expect(onResult).toHaveBeenCalledWith('Hola cómo estás.', expect.anything())
    })

    // F1-016 CORREGIDO: antes el handler sólo miraba el ÚLTIMO resultado del
    // evento y perdía el resto. Ahora recorre desde `resultIndex` y no descarta
    // nada de lo que el usuario dijo.
    it('[F1-016 corregido] conserva todos los resultados de un mismo evento', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([
        { transcript: 'comprar leche' },
        { transcript: 'llamar al médico' }
      ]))
      act(() => ultimaInstancia().emitEnd())

      expect(onResult).toHaveBeenCalledTimes(1)
      expect(onResult).toHaveBeenCalledWith(
        'Comprar leche llamar al médico.',
        expect.anything()
      )
    })

    it('ignora los resultados que todavía no son finales', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript: 'compr', isFinal: false }]))
      act(() => ultimaInstancia().emitResult([{ transcript: 'comprar pan' }]))
      act(() => ultimaInstancia().emitEnd())

      expect(onResult).toHaveBeenCalledTimes(1)
      expect(onResult).toHaveBeenCalledWith('Comprar pan.', expect.anything())
    })

    it('una sesión sin nada dictado no entrega resultado', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitEnd())

      expect(onResult).not.toHaveBeenCalled()
    })

    it('no arrastra lo dictado de una sesión a la siguiente', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript: 'primera tarea' }]))
      act(() => ultimaInstancia().emitEnd())

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript: 'segunda tarea' }]))
      act(() => ultimaInstancia().emitEnd())

      expect(onResult).toHaveBeenCalledTimes(2)
      expect(onResult).toHaveBeenNthCalledWith(1, 'Primera tarea.', expect.anything())
      expect(onResult).toHaveBeenNthCalledWith(2, 'Segunda tarea.', expect.anything())
    })

    it('descarta lo acumulado si la sesión termina en error', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      vi.spyOn(console, 'error').mockImplementation(() => {})

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript: 'a medio decir' }]))
      act(() => ultimaInstancia().emitError('network'))
      act(() => ultimaInstancia().emitEnd())

      expect(onResult).not.toHaveBeenCalled()
    })
  })

  // F1-020 CORREGIDO: antes los errores del reconocedor sólo llegaban a la
  // consola y el usuario se quedaba mirando un botón que no hacía nada. Ahora el
  // hook expone un error tipado que la pantalla puede mostrar.
  describe('[F1-020 corregido] estado de error tipado', () => {
    const dispararError = (codigo) => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      vi.spyOn(console, 'error').mockImplementation(() => {})

      act(() => result.current.start())
      act(() => ultimaInstancia().emitError(codigo))
      return result
    }

    it('arranca sin error', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      expect(result.current.error).toBeNull()
    })

    it.each([
      ['not-allowed', /permiso/i],
      ['service-not-allowed', /permiso/i],
      ['audio-capture', /micrófono/i],
      ['network', /conexión/i],
      ['no-speech', /no se escuchó/i],
      ['language-not-supported', /idioma/i]
    ])('expone el código %s con un mensaje para el usuario', (codigo, mensaje) => {
      const result = dispararError(codigo)

      expect(result.current.error?.code).toBe(codigo)
      expect(result.current.error?.message).toMatch(mensaje)
    })

    it('un código desconocido cae en un mensaje genérico, no en undefined', () => {
      const result = dispararError('marciano-inesperado')

      expect(result.current.error?.code).toBe('marciano-inesperado')
      expect(result.current.error?.message).toMatch(/\S/)
    })

    // Abortar es lo que hace el propio hook al desmontar o al reiniciar. No es
    // una falla que le importe al usuario: avisarle sería ruido.
    it('NO expone error cuando el reconocedor se aborta', () => {
      const result = dispararError('aborted')

      expect(result.current.error).toBeNull()
    })

    it('onnomatch expone un mensaje recuperable', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitNoMatch())

      expect(result.current.error?.code).toBe('nomatch')
      expect(result.current.error?.message).toMatch(/no se entendió/i)
    })

    it('clearError borra el error', () => {
      const result = dispararError('network')
      expect(result.current.error).not.toBeNull()

      act(() => result.current.clearError())

      expect(result.current.error).toBeNull()
    })

    it('un start nuevo limpia el error de la sesión anterior', () => {
      const result = dispararError('no-speech')
      expect(result.current.error).not.toBeNull()

      act(() => result.current.start())

      expect(result.current.error).toBeNull()
    })

    it('avisa cuando el navegador no soporta reconocimiento', () => {
      delete window.SpeechRecognition
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())

      expect(result.current.error?.code).toBe('not-supported')
      expect(result.current.error?.message).toMatch(/no soporta/i)
    })

    it('avisa cuando start() del navegador lanza', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(ultimaInstancia(), 'start').mockImplementation(() => {
        throw new Error('InvalidStateError')
      })

      act(() => result.current.start())

      expect(result.current.error?.code).toBe('start-failed')
      expect(result.current.isListening).toBe(false)
    })
  })

  describe('limpieza al desmontar', () => {
    // abort() corta de inmediato. stop() intentaría emitir un último resultado,
    // que es justo lo que no se quiere al abandonar la pantalla.
    it('aborta el reconocedor en vez de detenerlo', () => {
      const { result, unmount } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      const rec = ultimaInstancia()
      unmount()

      expect(rec.aborted).toBe(1)
      expect(rec.stopped).toBe(0)
    })

    it('cae en stop() si el navegador no expone abort()', () => {
      const { result, unmount } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      const rec = ultimaInstancia()
      rec.abort = undefined
      unmount()

      expect(rec.stopped).toBe(1)
    })

    // F3-006 CORREGIDO: el cleanup ahora desconecta los handlers antes de
    // cortar, así que un resultado tardío no puede persistir una tarea fantasma
    // en una pantalla que el usuario ya abandonó.
    it('[F3-006 corregido] un resultado tardío tras desmontar ya no llama a onResult', () => {
      const { result, unmount } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      const rec = ultimaInstancia()
      unmount()

      act(() => rec.emitResult([{ transcript: 'tarea fantasma' }]))
      act(() => rec.emitEnd())

      expect(onResult).not.toHaveBeenCalled()
    })
  })
})
