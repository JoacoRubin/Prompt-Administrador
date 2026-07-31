// Migración de índices de la colección `tasks` (F3-004).
//
// Contexto: el schema pasó de { userId: 1 } a { userId: 1, createdAt: -1 }.
// `autoIndex` de Mongoose CREA índices pero nunca los borra, así que sobre una
// base existente quedarían los dos. El viejo es prefijo del nuevo: no aporta
// nada y encarece cada escritura.
//
// Uso:
//   URI_DB="mongodb+srv://..." node scripts/migrate-task-indexes.mjs             # dry-run
//   URI_DB="mongodb+srv://..." node scripts/migrate-task-indexes.mjs --apply     # crea el compuesto
//   URI_DB="mongodb+srv://..." node scripts/migrate-task-indexes.mjs --apply --drop-legacy
//
// Por defecto NO modifica nada: muestra qué haría.

import mongoose from 'mongoose'

// Igual que config/env.js: si hay un .env al lado, se usa. Así la connection
// string nunca tiene que escribirse en la línea de comandos ni pegarse en
// ningún lado.
try {
  process.loadEnvFile()
} catch {
  // Sin .env: se espera URI_DB ya en el entorno.
}

const APLICAR = process.argv.includes('--apply')
const BORRAR_VIEJO = process.argv.includes('--drop-legacy')

const NUEVO = { userId: 1, createdAt: -1 }
const VIEJO = { userId: 1 }
const clave = (k) => JSON.stringify(k)

const uri = process.env.URI_DB
if (!uri) {
  console.error('Falta URI_DB. No se asume ninguna conexión por defecto.')
  process.exit(1)
}

// No imprimir la URI: lleva credenciales.
const destino = (() => {
  try {
    const u = new URL(uri.replace('mongodb+srv://', 'https://').replace('mongodb://', 'https://'))
    return `${u.hostname}${u.pathname}`
  } catch {
    return '(no se pudo derivar el host)'
  }
})()

console.log(`Modo      : ${APLICAR ? 'APLICAR' : 'DRY-RUN (no modifica nada)'}`)
console.log(`Destino   : ${destino}`)
console.log(`Borrar viejo: ${BORRAR_VIEJO ? 'sí' : 'no'}\n`)

await mongoose.connect(uri)
const tasks = mongoose.connection.collection('tasks')

const listar = async (titulo) => {
  const índices = await tasks.indexes()
  console.log(titulo)
  for (const i of índices) {
    console.log(`  ${i.name.padEnd(28)} ${clave(i.key)}`)
  }
  console.log()
  return índices
}

const antes = await listar('Índices actuales:')

const total = await tasks.estimatedDocumentCount()
console.log(`Documentos en la colección: ${total.toLocaleString()}\n`)

const yaTieneNuevo = antes.some((i) => clave(i.key) === clave(NUEVO))
const tieneViejo = antes.some((i) => clave(i.key) === clave(VIEJO))

// --- Crear el compuesto ---
if (yaTieneNuevo) {
  console.log('[=] El índice compuesto ya existe: nada que crear.')
} else if (!APLICAR) {
  console.log(`[·] CREARÍA ${clave(NUEVO)} en segundo plano.`)
} else {
  console.log(`[+] Creando ${clave(NUEVO)}...`)
  const t0 = Date.now()
  // MongoDB 4.2+ usa construcción híbrida: no bloquea lecturas ni escrituras
  // durante el grueso del build, sólo toma un lock breve al inicio y al final.
  await tasks.createIndex(NUEVO, { name: 'userId_1_createdAt_-1', background: true })
  console.log(`[+] Creado en ${((Date.now() - t0) / 1000).toFixed(1)}s`)
}

// --- Borrar el de un solo campo ---
if (!tieneViejo) {
  console.log('[=] El índice { userId: 1 } no está presente: nada que borrar.')
} else if (!BORRAR_VIEJO) {
  console.log('[!] { userId: 1 } sigue presente. Es prefijo del compuesto, así que')
  console.log('    no lo usa ninguna query y encarece cada escritura.')
  console.log('    Para eliminarlo, volvé a correr con --apply --drop-legacy.')
} else if (!APLICAR) {
  console.log(`[·] BORRARÍA ${clave(VIEJO)}.`)
} else {
  // Se borra DESPUÉS de confirmar que el compuesto existe: nunca se deja la
  // colección sin índice que sirva el filtro por userId.
  const ahora = await tasks.indexes()
  if (!ahora.some((i) => clave(i.key) === clave(NUEVO))) {
    console.error('[x] Abortado: el compuesto no está confirmado. No se borra nada.')
    await mongoose.connection.close()
    process.exit(1)
  }
  const viejo = ahora.find((i) => clave(i.key) === clave(VIEJO))
  console.log(`[-] Borrando ${viejo.name}...`)
  await tasks.dropIndex(viejo.name)
  console.log('[-] Borrado.')
}

console.log()
if (APLICAR) {
  await listar('Índices finales:')

  // Verificación real: el plan no debe ordenar en memoria.
  const muestra = await tasks.findOne({}, { projection: { userId: 1 } })
  if (muestra) {
    const plan = await tasks
      .find({ userId: muestra.userId })
      .sort({ createdAt: -1 })
      .limit(200)
      .explain('executionStats')

    const etapas = []
    let nodo = plan.executionStats.executionStages
    while (nodo) { etapas.push(nodo.stage); nodo = nodo.inputStage }

    console.log(`Plan de GET /tasks: ${etapas.join(' <- ')}`)
    console.log(etapas.includes('SORT')
      ? '[x] TODAVÍA ordena en memoria. Revisar.'
      : '[ok] Sin etapa SORT: el índice sirve el orden.')
  } else {
    console.log('(colección vacía: no se pudo verificar el plan)')
  }
} else {
  console.log('Dry-run terminado. Nada se modificó. Agregá --apply para ejecutar.')
}

await mongoose.connection.close()
