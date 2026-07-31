// Regresión de F3-004 (Medio): el schema declaraba sólo { userId: 1 }, así que
// la query de listado resolvía el filtro por índice pero ordenaba EN MEMORIA.
// Se verifica contra el plan de ejecución real, no leyendo el archivo.
import { describe, it, expect, beforeAll } from 'vitest'
import mongoose from 'mongoose'
import { Task } from '../../src/models/tasks.model.js'

const etapas = (plan) => {
  const lista = []
  let nodo = plan.executionStats.executionStages
  while (nodo) { lista.push(nodo.stage); nodo = nodo.inputStage }
  return lista
}

describe('Índices de tareas [F3-004]', () => {
  beforeAll(async () => {
    await Task.init()
  })

  it('el schema declara el índice compuesto por usuario y fecha', async () => {
    const índices = await Task.collection.indexes()
    const nombres = índices.map((i) => JSON.stringify(i.key))

    expect(nombres).toContain('{"userId":1,"createdAt":-1}')
  })

  // OJO con el alcance de este test: corre sobre una base que nace vacía, donde
  // el índice viejo nunca existió. Prueba que el SCHEMA ya no lo declara, NO que
  // esté ausente en producción.
  //
  // En una base existente sigue estando: `autoIndex` de Mongoose crea índices
  // pero nunca los borra. Eliminarlo es una migración explícita, y para eso está
  // `scripts/migrate-task-indexes.mjs --apply --drop-legacy`.
  it('el schema ya no declara el índice de un solo campo (base nueva)', async () => {
    const índices = await Task.collection.indexes()
    const nombres = índices.map((i) => JSON.stringify(i.key))

    expect(nombres).not.toContain('{"userId":1}')
  })

  it('la query de listado NO ordena en memoria', async () => {
    const userId = new mongoose.Types.ObjectId()
    const base = Date.now()

    await Task.collection.insertMany(
      Array.from({ length: 200 }, (_, i) => ({
        text: `tarea ${i}`,
        userId,
        done: false,
        createdAt: new Date(base + i * 1000),
        updatedAt: new Date(base + i * 1000)
      }))
    )

    const plan = await Task.find({ userId })
      .sort({ createdAt: -1 })
      .limit(200)
      .explain('executionStats')

    const stages = etapas(plan)

    expect(stages, `plan obtenido: ${stages.join(' <- ')}`).not.toContain('SORT')
    expect(stages).toContain('IXSCAN')
  })

  it('usa el índice compuesto y no un barrido de colección', async () => {
    const userId = new mongoose.Types.ObjectId()
    await Task.collection.insertMany([
      { text: 'una', userId, done: false, createdAt: new Date(), updatedAt: new Date() }
    ])

    const plan = await Task.find({ userId }).sort({ createdAt: -1 }).explain('executionStats')

    expect(etapas(plan)).not.toContain('COLLSCAN')
  })

  it('el índice único de usuarios sigue declarado', async () => {
    const { User } = await import('../../src/models/auth.model.js')
    await User.init()

    const índices = await User.collection.indexes()
    const únicos = índices.filter((i) => i.unique).map((i) => JSON.stringify(i.key))

    expect(únicos).toContain('{"email":1}')
    expect(únicos).toContain('{"username":1}')
  })
})
