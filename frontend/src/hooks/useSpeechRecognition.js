// hooks/useSpeechRecognition.js - Custom hook para reconocimiento de voz
//
// Modelo mental: UN dictado NO es UN evento `onresult`.
//
// Con `continuous = true`, Web Speech mantiene la sesión abierta y emite varios
// resultados FINALES por dictado, uno por cada segmento que el motor cierra al
// detectar una pausa. `interimResults = false` sólo evita que lleguen los
// parciales; no reduce la sesión a un único resultado.
//
// Por eso los segmentos se acumulan durante la sesión y se entregan UNA sola vez
// cuando el reconocimiento termina (`onend`), sea porque el usuario apretó parar
// o porque el motor cerró solo.
import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  beginVoiceOperation,
  completeVoiceOperation,
  recordVoicePerformanceEvent
} from '../utils/voicePerformance'

/**
 * Normaliza lo dictado: espacios colapsados, minúsculas, mayúscula inicial y
 * punto final. Devuelve null si no queda nada que valga la pena guardar.
 */
const normalizar = (crudo) => {
  const limpio = crudo.replace(/\s+/g, ' ').trim()
  if (limpio.length < 2) return null

  const enMinusculas = limpio.toLowerCase()
  const conMayuscula = enMinusculas.charAt(0).toUpperCase() + enMinusculas.slice(1)
  return conMayuscula.endsWith('.') ? conMayuscula : `${conMayuscula}.`
}

// Cada mensaje dice qué pasó y qué puede hacer la persona al respecto. Un
// "error de reconocimiento" a secas no le sirve a nadie (F1-020).
const MENSAJES_DE_ERROR = {
  'not-allowed': 'El navegador bloqueó el permiso para usar el micrófono. Habilitalo desde el candado de la barra de direcciones y probá de nuevo.',
  'service-not-allowed': 'El navegador bloqueó el permiso para el servicio de dictado. Revisá los permisos del sitio y probá de nuevo.',
  'audio-capture': 'No se detectó ningún micrófono. Conectá uno o elegí otro dispositivo de entrada y probá de nuevo.',
  network: 'No se pudo conectar con el servicio de dictado. Revisá tu conexión y probá de nuevo.',
  'no-speech': 'No se escuchó nada. Acercate al micrófono y probá de nuevo.',
  'language-not-supported': 'El navegador no soporta el idioma configurado para el dictado.',
  nomatch: 'No se entendió lo que dijiste. Probá de nuevo, hablando un poco más despacio.',
  'not-supported': 'Este navegador no soporta el dictado por voz. Podés escribir la tarea a mano.',
  'start-failed': 'No se pudo iniciar el dictado. Probá de nuevo en unos segundos.'
}

const MENSAJE_GENERICO = 'Falló el dictado por voz. Probá de nuevo, o escribí la tarea a mano.'

const describirError = (code) => ({
  code,
  message: MENSAJES_DE_ERROR[code] ?? MENSAJE_GENERICO
})

export const useSpeechRecognition = ({ onResult, lang = 'es-AR' }) => {
  const [isListening, setIsListening] = useState(false)
  // { code, message } | null. Tipado a propósito: la pantalla decide cómo
  // mostrarlo, pero no tiene que conocer los códigos de Web Speech.
  const [error, setError] = useState(null)
  const recognitionRef = useRef(null)
  const voiceOperationRef = useRef(null)
  // Segmentos finales de la sesión en curso, en orden de llegada.
  const segmentosRef = useRef([])
  const isSupported = useMemo(() => {
    return !!(window.SpeechRecognition || window.webkitSpeechRecognition)
  }, [])

  useEffect(() => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition

    if (!SpeechRecognition) {
      console.warn('SpeechRecognition no está disponible en este navegador')
      return
    }

    const recognition = new SpeechRecognition()
    recognition.lang = lang
    recognition.continuous = true
    recognition.interimResults = false

    recognition.onresult = (event) => {
      const voiceOperation = voiceOperationRef.current
      recordVoicePerformanceEvent(
        voiceOperation,
        'recognition_first_result_observed'
      )

      // Se recorren TODOS los resultados nuevos del evento, no sólo el último.
      // Un evento puede traer más de un final y quedarse con `results.at(-1)`
      // descartaba texto que el usuario efectivamente dijo (F1-016).
      const desde = event.resultIndex ?? 0
      for (let i = desde; i < event.results.length; i += 1) {
        const resultado = event.results[i]
        if (!resultado?.isFinal) continue

        recordVoicePerformanceEvent(
          voiceOperation,
          'recognition_final_result_observed'
        )

        const texto = resultado[0]?.transcript?.trim()
        if (texto) segmentosRef.current.push(texto)
      }
    }

    /** Entrega lo acumulado como UN solo resultado y cierra la operación. */
    const entregar = () => {
      const voiceOperation = voiceOperationRef.current
      const transcript = normalizar(segmentosRef.current.join(' '))
      segmentosRef.current = []

      if (!transcript) {
        completeVoiceOperation(voiceOperation, 'aborted')
        voiceOperationRef.current = null
        return
      }

      recordVoicePerformanceEvent(
        voiceOperation,
        'recognition_result_forwarded'
      )
      voiceOperationRef.current = null

      try {
        onResult(transcript, voiceOperation)
      } catch (error) {
        completeVoiceOperation(voiceOperation, 'error')
        throw error
      }
    }

    recognition.onerror = (event) => {
      // Lo dictado hasta el error se descarta: no hay forma de afirmar que esté
      // completo, y media frase guardada es peor que nada.
      segmentosRef.current = []
      const abortado = event.error === 'aborted'
      completeVoiceOperation(
        voiceOperationRef.current,
        abortado ? 'aborted' : 'error'
      )
      voiceOperationRef.current = null
      console.error('Error en reconocimiento de voz:', event)
      // `aborted` lo produce el propio hook al desmontar o al reiniciar la
      // sesión: no es una falla que le importe a quien está dictando.
      if (!abortado) setError(describirError(event.error))
      setIsListening(false)
    }

    // El motor escuchó algo pero no pudo transcribirlo con confianza. No es un
    // error de sesión, así que no se descarta lo ya acumulado: sólo se avisa.
    recognition.onnomatch = () => {
      setError(describirError('nomatch'))
    }

    recognition.onend = () => {
      entregar()
      setIsListening(false)
    }

    recognitionRef.current = recognition

    return () => {
      // Desconectar los handlers ANTES de cortar: si no, un resultado tardío
      // todavía ejecuta onResult después del desmontaje y persiste una tarea
      // fantasma en una pantalla que el usuario ya abandonó (F3-006).
      recognition.onresult = null
      recognition.onerror = null
      recognition.onnomatch = null
      recognition.onend = null

      completeVoiceOperation(voiceOperationRef.current, 'aborted')
      voiceOperationRef.current = null
      segmentosRef.current = []

      // abort() corta de inmediato; stop() intenta emitir un último resultado,
      // que es justo lo que no queremos al desmontar.
      if (typeof recognition.abort === 'function') {
        recognition.abort()
      } else {
        recognition.stop()
      }
      recognitionRef.current = null
    }
  }, [lang, onResult])

  const clearError = useCallback(() => setError(null), [])

  const start = useCallback(() => {
    if (!isSupported) {
      setError(describirError('not-supported'))
      return
    }

    if (recognitionRef.current && !isListening) {
      // Empezar de nuevo borra el aviso anterior: si el problema persiste, el
      // reconocedor lo va a volver a reportar en esta sesión.
      setError(null)
      completeVoiceOperation(voiceOperationRef.current, 'aborted')
      const voiceOperation = beginVoiceOperation()
      voiceOperationRef.current = voiceOperation
      segmentosRef.current = []
      recordVoicePerformanceEvent(
        voiceOperation,
        'recognition_start_requested'
      )

      try {
        recognitionRef.current.start()
        setIsListening(true)
      } catch (error) {
        completeVoiceOperation(voiceOperation, 'error')
        voiceOperationRef.current = null
        console.error('Error al iniciar reconocimiento:', error)
        setError(describirError('start-failed'))
      }
    }
  }, [isListening, isSupported])

  const stop = useCallback(() => {
    if (recognitionRef.current && isListening) {
      // stop() dispara onend, y ahí se entrega lo acumulado.
      recognitionRef.current.stop()
      setIsListening(false)
    }
  }, [isListening])

  const toggle = useCallback(() => {
    if (isListening) {
      stop()
    } else {
      start()
    }
  }, [isListening, start, stop])

  return {
    isListening,
    isSupported,
    error,
    clearError,
    start,
    stop,
    toggle
  }
}
