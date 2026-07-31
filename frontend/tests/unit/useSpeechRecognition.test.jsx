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
    this.onend = null
    this.started = 0
    this.stopped = 0
    FakeSpeechRecognition.instances.push(this)
  }

  start () { this.started += 1 }
  stop () { this.stopped += 1 }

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
    const dictar = (transcript) => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))
      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript }]))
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
    it('reenvía el resultado final una sola vez', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([{ transcript: 'comprar pan' }]))

      expect(onResult).toHaveBeenCalledTimes(1)
    })

    // Hallazgo F1-016, Medio, abierto: el handler sólo mira el ÚLTIMO resultado
    // del evento. Si llegan dos finales juntos, el primero se pierde.
    it('[F1-016 abierto] pierde resultados cuando el evento trae más de uno', () => {
      const { result } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      act(() => ultimaInstancia().emitResult([
        { transcript: 'comprar leche' },
        { transcript: 'llamar al médico' }
      ]))

      expect(onResult).toHaveBeenCalledTimes(1)
      expect(onResult).toHaveBeenCalledWith('Llamar al médico.', expect.anything())
    })
  })

  describe('limpieza al desmontar', () => {
    it('detiene el reconocedor', () => {
      const { result, unmount } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      const rec = ultimaInstancia()
      unmount()

      expect(rec.stopped).toBeGreaterThanOrEqual(1)
    })

    // Hallazgo F3-006 / F1-018, Medio, abierto: el cleanup llama stop() pero no
    // desconecta los handlers ni anula la ref. stop() intenta emitir un último
    // resultado, así que un evento tardío todavía ejecuta onResult y puede
    // persistir una tarea después de que el usuario abandonó la pantalla.
    it('[F3-006 abierto] un resultado tardío tras desmontar todavía llama a onResult', () => {
      const { result, unmount } = renderHook(() => useSpeechRecognition({ onResult }))

      act(() => result.current.start())
      const rec = ultimaInstancia()
      unmount()

      act(() => rec.emitResult([{ transcript: 'tarea fantasma' }]))

      // Llega igual, y encima sin handle de medición: el cleanup ya lo anuló.
      // O sea que la tarea fantasma se crearía fuera de toda instrumentación.
      expect(onResult).toHaveBeenCalledWith('Tarea fantasma.', null)
    })
  })
})
