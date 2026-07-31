const MAX_OPERATIONS = 50
const MARK_PREFIX = 'voice-perf'
const VALID_EVENTS = new Set([
  'recognition_start_requested',
  'recognition_first_result_observed',
  'recognition_final_result_observed',
  'recognition_result_forwarded',
  'tasks_post_started',
  'tasks_post_finished',
  'ui_task_committed'
])
const VALID_OUTCOMES = new Set(['ok', 'error', 'aborted'])

const hasRandomIdSource = typeof window !== 'undefined' &&
  (typeof window.crypto?.randomUUID === 'function' ||
    typeof window.crypto?.getRandomValues === 'function')

const enabled = typeof window !== 'undefined' &&
  typeof window.performance !== 'undefined' &&
  typeof window.performance.mark === 'function' &&
  typeof window.performance.measure === 'function' &&
  hasRandomIdSource &&
  (import.meta.env.DEV || import.meta.env.VITE_VOICE_PERF_ENABLED === 'true')

const operations = []
const recordsByHandle = new WeakMap()

const createId = () => {
  if (typeof window.crypto?.randomUUID === 'function') {
    return window.crypto.randomUUID()
  }

  const bytes = new Uint32Array(4)
  window.crypto.getRandomValues(bytes)
  return Array.from(bytes, (value) => value.toString(16).padStart(8, '0')).join('')
}

const markName = (record, eventName) => `${MARK_PREFIX}:${record.operationId}:${eventName}`

const clearPerformanceEntries = (record) => {
  for (const eventName of record.observedEvents) {
    window.performance.clearMarks(markName(record, eventName))
  }
  window.performance.clearMeasures(`${MARK_PREFIX}:${record.operationId}`)
}

const durationBetween = (record, startEvent, endEvent) => {
  const measureName = `${MARK_PREFIX}:${record.operationId}`

  try {
    window.performance.measure(
      measureName,
      markName(record, startEvent),
      markName(record, endEvent)
    )
    const entries = window.performance.getEntriesByName(measureName, 'measure')
    const duration = entries[entries.length - 1]?.duration
    return Number.isFinite(duration) ? Math.round(duration * 100) / 100 : undefined
  } catch {
    return undefined
  } finally {
    window.performance.clearMeasures(measureName)
  }
}

const captureMeasures = (record, eventName) => {
  if (eventName === 'recognition_first_result_observed') {
    record.measures.web_speech_start_to_first_result_ms = durationBetween(
      record,
      'recognition_start_requested',
      eventName
    )
  }

  if (eventName === 'recognition_final_result_observed') {
    record.measures.web_speech_start_to_final_result_ms = durationBetween(
      record,
      'recognition_start_requested',
      eventName
    )
  }

  if (eventName === 'tasks_post_finished') {
    record.measures.tasks_post_client_rtt_ms = durationBetween(
      record,
      'tasks_post_started',
      eventName
    )
  }

  if (eventName === 'ui_task_committed') {
    record.measures.post_finished_to_ui_commit_ms = durationBetween(
      record,
      'tasks_post_finished',
      eventName
    )
    record.measures.voice_observable_total_ms = durationBetween(
      record,
      'recognition_start_requested',
      eventName
    )
  }
}

const removeOldestOperation = () => {
  const oldest = operations.shift()
  if (!oldest) return

  recordsByHandle.delete(oldest.handle)
  clearPerformanceEntries(oldest)
}

export const beginVoiceOperation = () => {
  if (!enabled) return null

  const handle = Object.freeze({})
  const record = {
    handle,
    operationId: createId(),
    outcome: null,
    observedEvents: new Set(),
    events: [],
    measures: {}
  }

  recordsByHandle.set(handle, record)
  operations.push(record)

  if (operations.length > MAX_OPERATIONS) {
    removeOldestOperation()
  }

  return handle
}

export const recordVoicePerformanceEvent = (handle, eventName, outcome = 'ok') => {
  if (!enabled || !handle || !VALID_EVENTS.has(eventName) || !VALID_OUTCOMES.has(outcome)) {
    return
  }

  const record = recordsByHandle.get(handle)
  if (!record || record.outcome || record.observedEvents.has(eventName)) return

  window.performance.mark(markName(record, eventName))
  record.observedEvents.add(eventName)

  const elapsedMs = durationBetween(
    record,
    'recognition_start_requested',
    eventName
  )

  record.events.push({
    name: eventName,
    outcome,
    ...(elapsedMs === undefined ? {} : { elapsed_ms: elapsedMs })
  })
  captureMeasures(record, eventName)
}

export const completeVoiceOperation = (handle, outcome) => {
  if (!enabled || !handle || !VALID_OUTCOMES.has(outcome)) return

  const record = recordsByHandle.get(handle)
  if (!record || record.outcome) return

  record.outcome = outcome
  recordsByHandle.delete(handle)
  clearPerformanceEntries(record)
}

export const getVoicePerformanceSnapshot = () => operations.map((record) => ({
  operation_id: record.operationId,
  outcome: record.outcome,
  events: record.events.map((event) => ({ ...event })),
  measures_ms: { ...record.measures }
}))

export const clearVoicePerformance = () => {
  for (const record of operations) {
    recordsByHandle.delete(record.handle)
    clearPerformanceEntries(record)
  }
  operations.length = 0
}

const existingDebugApi = enabled
  ? Object.getOwnPropertyDescriptor(window, '__VOICE_PERF__')
  : undefined

if (enabled && (!existingDebugApi || existingDebugApi.configurable)) {
  Object.defineProperty(window, '__VOICE_PERF__', {
    value: Object.freeze({
      snapshot: getVoicePerformanceSnapshot,
      clear: clearVoicePerformance
    }),
    configurable: true
  })
}
