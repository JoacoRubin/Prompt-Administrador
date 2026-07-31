// La instrumentación de F3-002 la escribió la propia auditoría, así que también
// tiene que estar bajo test: mide latencia y NO debe filtrar contenido dictado.
import { describe, it, expect, beforeEach } from 'vitest'
import {
  beginVoiceOperation,
  recordVoicePerformanceEvent,
  completeVoiceOperation,
  getVoicePerformanceSnapshot,
  clearVoicePerformance
} from '../../src/utils/voicePerformance.js'

describe('voicePerformance', () => {
  beforeEach(() => clearVoicePerformance())

  it('está habilitada en el entorno de test', () => {
    expect(beginVoiceOperation()).not.toBeNull()
  })

  it('registra una operación con su identificador', () => {
    beginVoiceOperation()

    const snapshot = getVoicePerformanceSnapshot()
    expect(snapshot).toHaveLength(1)
    expect(snapshot[0].operation_id).toBeTruthy()
    expect(snapshot[0].outcome).toBeNull()
  })

  it('usa un identificador distinto por operación', () => {
    beginVoiceOperation()
    beginVoiceOperation()

    const [a, b] = getVoicePerformanceSnapshot()
    expect(a.operation_id).not.toBe(b.operation_id)
  })

  it('acumula los eventos válidos en orden', () => {
    const op = beginVoiceOperation()
    recordVoicePerformanceEvent(op, 'recognition_start_requested')
    recordVoicePerformanceEvent(op, 'recognition_final_result_observed')
    recordVoicePerformanceEvent(op, 'tasks_post_started')

    const [registro] = getVoicePerformanceSnapshot()
    expect(registro.events.map((e) => e.name)).toEqual([
      'recognition_start_requested',
      'recognition_final_result_observed',
      'tasks_post_started'
    ])
  })

  it('calcula duraciones entre hitos', () => {
    const op = beginVoiceOperation()
    recordVoicePerformanceEvent(op, 'recognition_start_requested')
    recordVoicePerformanceEvent(op, 'tasks_post_started')
    recordVoicePerformanceEvent(op, 'tasks_post_finished')

    const [registro] = getVoicePerformanceSnapshot()
    expect(registro.measures_ms.tasks_post_client_rtt_ms).toBeTypeOf('number')
    expect(registro.measures_ms.tasks_post_client_rtt_ms).toBeGreaterThanOrEqual(0)
  })

  it('ignora nombres de evento desconocidos', () => {
    const op = beginVoiceOperation()
    recordVoicePerformanceEvent(op, 'evento_inventado')

    expect(getVoicePerformanceSnapshot()[0].events).toEqual([])
  })

  it('ignora un evento repetido', () => {
    const op = beginVoiceOperation()
    recordVoicePerformanceEvent(op, 'recognition_start_requested')
    recordVoicePerformanceEvent(op, 'recognition_start_requested')

    expect(getVoicePerformanceSnapshot()[0].events).toHaveLength(1)
  })

  it('ignora un handle nulo sin romper', () => {
    expect(() => recordVoicePerformanceEvent(null, 'tasks_post_started')).not.toThrow()
    expect(() => completeVoiceOperation(null, 'ok')).not.toThrow()
  })

  it.each(['ok', 'error', 'aborted'])('cierra la operación con resultado %s', (outcome) => {
    const op = beginVoiceOperation()
    recordVoicePerformanceEvent(op, 'recognition_start_requested')
    completeVoiceOperation(op, outcome)

    expect(getVoicePerformanceSnapshot()[0].outcome).toBe(outcome)
  })

  it('rechaza un resultado que no está en la lista', () => {
    const op = beginVoiceOperation()
    completeVoiceOperation(op, 'resultado_raro')

    expect(getVoicePerformanceSnapshot()[0].outcome).toBeNull()
  })

  it('no acepta más eventos después de cerrada', () => {
    const op = beginVoiceOperation()
    completeVoiceOperation(op, 'ok')
    recordVoicePerformanceEvent(op, 'tasks_post_started')

    expect(getVoicePerformanceSnapshot()[0].events).toEqual([])
  })

  it('no se cierra dos veces', () => {
    const op = beginVoiceOperation()
    completeVoiceOperation(op, 'ok')
    completeVoiceOperation(op, 'error')

    expect(getVoicePerformanceSnapshot()[0].outcome).toBe('ok')
  })

  it('el buffer circular no supera las 50 operaciones', () => {
    for (let i = 0; i < 120; i++) beginVoiceOperation()

    expect(getVoicePerformanceSnapshot()).toHaveLength(50)
  })

  it('descarta las más viejas al desbordar', () => {
    const primera = beginVoiceOperation()
    recordVoicePerformanceEvent(primera, 'recognition_start_requested')
    const idPrimera = getVoicePerformanceSnapshot()[0].operation_id

    for (let i = 0; i < 60; i++) beginVoiceOperation()

    const ids = getVoicePerformanceSnapshot().map((r) => r.operation_id)
    expect(ids).not.toContain(idPrimera)
  })

  it('clearVoicePerformance deja el buffer vacío', () => {
    beginVoiceOperation()
    beginVoiceOperation()
    clearVoicePerformance()

    expect(getVoicePerformanceSnapshot()).toEqual([])
  })

  // El requisito de privacidad no es opcional: esto mide un ERP por voz.
  it('el snapshot NO contiene transcripciones ni datos personales', () => {
    const op = beginVoiceOperation()
    recordVoicePerformanceEvent(op, 'recognition_start_requested')
    recordVoicePerformanceEvent(op, 'recognition_final_result_observed')
    recordVoicePerformanceEvent(op, 'tasks_post_started')
    completeVoiceOperation(op, 'ok')

    const serializado = JSON.stringify(getVoicePerformanceSnapshot())

    for (const prohibido of ['transcript', 'text', 'token', 'userId', 'email', 'password']) {
      expect(serializado).not.toContain(prohibido)
    }
  })

  it('expone la API de depuración en window sin poder pisarla accidentalmente', () => {
    expect(window.__VOICE_PERF__).toBeDefined()
    expect(window.__VOICE_PERF__.snapshot).toBeTypeOf('function')
    expect(Object.isFrozen(window.__VOICE_PERF__)).toBe(true)
  })

  it('no envía telemetría a ningún lado', () => {
    // El módulo no debe hacer red: si lo hiciera, MSW cortaría con onUnhandledRequest.
    const op = beginVoiceOperation()
    recordVoicePerformanceEvent(op, 'recognition_start_requested')
    completeVoiceOperation(op, 'ok')

    expect(getVoicePerformanceSnapshot()).toHaveLength(1)
  })
})
