// hooks/useAsistenteDeVoz.js — Voz contra el servicio propio, no contra el navegador.
//
// EN QUÉ SE DIFERENCIA DE `useSpeechRecognition`
// ──────────────────────────────────────────────
// Aquel hook usa la Web Speech API: el navegador manda el audio a Google, y lo
// que vuelve es TEXTO CRUDO que se guarda tal cual como título de la tarea.
// No hay intención, no hay entidades, no hay forma de medirlo ni de cambiarlo.
//
// Este hook graba el audio con MediaRecorder y lo manda al servicio de `voz/`,
// que devuelve un turno completo: qué se transcribió, qué intención se detectó,
// qué decidió la política, si hace falta confirmar, y el audio de la respuesta.
//
// Los dos hooks conviven a propósito. La pantalla deja elegir entre ambos para
// poder compararlos en vivo, que es más útil que reemplazar uno por otro: se ve
// la diferencia entre dictar y conversar.
//
// EL FORMATO DE AUDIO NO SE ELIGE, SE NEGOCIA. Chrome graba en webm/opus,
// Safari en mp4/aac. Se prueba en orden lo que el navegador declare soportar,
// porque forzar un tipo que no soporta devuelve un Blob vacío sin avisar.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const URL_ASISTENTE = import.meta.env.VITE_VOZ_URL ?? 'http://localhost:8000'

const FORMATOS_PREFERIDOS = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus'
]

const elegirFormato = () => {
  if (typeof MediaRecorder === 'undefined') return null
  return FORMATOS_PREFERIDOS.find((tipo) => MediaRecorder.isTypeSupported?.(tipo)) ?? null
}

const extensionDe = (tipo) => {
  if (!tipo) return 'webm'
  if (tipo.includes('mp4')) return 'mp4'
  if (tipo.includes('ogg')) return 'ogg'
  return 'webm'
}

// Mismo criterio que el hook de Web Speech: cada mensaje dice qué pasó y qué
// puede hacer la persona. Un "error" a secas no le sirve a nadie.
const MENSAJES_DE_ERROR = {
  'not-allowed': 'El navegador bloqueó el permiso para usar el micrófono. Habilitalo desde el candado de la barra de direcciones y probá de nuevo.',
  'audio-capture': 'No se detectó ningún micrófono. Conectá uno o elegí otro dispositivo de entrada y probá de nuevo.',
  'not-supported': 'Este navegador no puede grabar audio. Probá con Chrome o Edge, o escribí la tarea a mano.',
  'sin-audio': 'La grabación salió vacía. Mantené el botón hasta terminar de hablar y probá de nuevo.',
  'servicio-caido': `No se pudo conectar con el asistente de voz en ${URL_ASISTENTE}. Verificá que esté levantado.`,
  'sin-sesion': 'Tu sesión venció. Volvé a iniciar sesión para usar el asistente.',
  'servicio-error': 'El asistente de voz falló al procesar el audio. Probá de nuevo.'
}

const describirError = (code, detalle) => ({
  code,
  message: detalle ?? MENSAJES_DE_ERROR[code] ?? 'Falló el asistente de voz. Probá de nuevo.'
})

/**
 * @param {object} opciones
 * @param {(turno: object) => void} [opciones.onTurno] Se llama con el turno completo.
 * @param {string} [opciones.hilo] Identifica la conversación. Turnos del mismo
 *   hilo comparten memoria: es lo que permite que "dale" confirme lo anterior.
 * @param {boolean} [opciones.reproducirRespuesta] Si el asistente contesta hablando.
 */
export const useAsistenteDeVoz = ({
  onTurno,
  hilo = 'web',
  reproducirRespuesta = true
} = {}) => {
  const [isListening, setIsListening] = useState(false)
  const [procesando, setProcesando] = useState(false)
  const [error, setError] = useState(null)
  const [ultimoTurno, setUltimoTurno] = useState(null)

  const grabadorRef = useRef(null)
  const fragmentosRef = useRef([])
  const pistaRef = useRef(null)
  const audioRef = useRef(null)
  // Evita que una respuesta que llega tarde pise a un turno más nuevo.
  const turnoVigenteRef = useRef(0)

  const isSupported = useMemo(
    () => typeof navigator !== 'undefined'
      && !!navigator.mediaDevices?.getUserMedia
      && typeof MediaRecorder !== 'undefined',
    []
  )

  const clearError = useCallback(() => setError(null), [])

  const soltarMicrofono = useCallback(() => {
    // Sin esto el indicador de grabación del navegador queda prendido para
    // siempre, aunque el asistente ya no esté escuchando.
    pistaRef.current?.getTracks().forEach((pista) => pista.stop())
    pistaRef.current = null
  }, [])

  const enviar = useCallback(async (audio, tipo) => {
    const token = localStorage.getItem('token')
    if (!token) {
      setError(describirError('sin-sesion'))
      return
    }

    const miTurno = ++turnoVigenteRef.current
    setProcesando(true)

    try {
      const cuerpo = new FormData()
      cuerpo.append('archivo', audio, `comando.${extensionDe(tipo)}`)
      cuerpo.append('hilo', hilo)

      const respuesta = await fetch(`${URL_ASISTENTE}/turno/audio`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: cuerpo
      })

      if (respuesta.status === 401) {
        setError(describirError('sin-sesion'))
        return
      }
      if (!respuesta.ok) {
        const detalle = await respuesta.json().catch(() => null)
        setError(describirError('servicio-error', detalle?.detail))
        return
      }

      const turno = await respuesta.json()
      // Llegó tarde: ya hay un turno más nuevo en curso.
      if (miTurno !== turnoVigenteRef.current) return

      setUltimoTurno(turno)
      onTurno?.(turno)

      if (reproducirRespuesta && turno.audio_respuesta_base64) {
        audioRef.current?.pause()
        const reproductor = new Audio(`data:audio/mp3;base64,${turno.audio_respuesta_base64}`)
        audioRef.current = reproductor
        // Si el navegador bloquea la reproducción automática, el texto sigue
        // en pantalla: la respuesta no se pierde, solo no se escucha.
        reproductor.play().catch(() => {})
      }
    } catch {
      setError(describirError('servicio-caido'))
    } finally {
      if (miTurno === turnoVigenteRef.current) setProcesando(false)
    }
  }, [hilo, onTurno, reproducirRespuesta])

  const start = useCallback(async () => {
    if (isListening || procesando) return
    setError(null)

    if (!isSupported) {
      setError(describirError('not-supported'))
      return
    }

    let pista
    try {
      pista = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (fallo) {
      const code = fallo?.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture'
      setError(describirError(code))
      return
    }

    pistaRef.current = pista
    fragmentosRef.current = []

    const tipo = elegirFormato()
    const grabador = new MediaRecorder(pista, tipo ? { mimeType: tipo } : undefined)
    grabadorRef.current = grabador

    grabador.ondataavailable = (evento) => {
      if (evento.data?.size > 0) fragmentosRef.current.push(evento.data)
    }

    grabador.onstop = async () => {
      soltarMicrofono()
      setIsListening(false)

      const audio = new Blob(fragmentosRef.current, { type: grabador.mimeType || tipo })
      fragmentosRef.current = []

      // Menos de mil bytes es ruido de arranque, no una frase.
      if (audio.size < 1000) {
        setError(describirError('sin-audio'))
        return
      }
      await enviar(audio, grabador.mimeType || tipo)
    }

    grabador.start()
    setIsListening(true)
  }, [enviar, isListening, isSupported, procesando, soltarMicrofono])

  const stop = useCallback(() => {
    if (grabadorRef.current?.state === 'recording') grabadorRef.current.stop()
  }, [])

  const toggle = useCallback(() => {
    if (isListening) stop()
    else start()
  }, [isListening, start, stop])

  // Desmontar con el micrófono abierto lo dejaría prendido.
  useEffect(() => () => {
    if (grabadorRef.current?.state === 'recording') grabadorRef.current.stop()
    soltarMicrofono()
    audioRef.current?.pause()
  }, [soltarMicrofono])

  return {
    isListening,
    isSupported,
    procesando,
    error,
    clearError,
    ultimoTurno,
    start,
    stop,
    toggle
  }
}
