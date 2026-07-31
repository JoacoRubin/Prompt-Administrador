// Estas variables se fijan en el nivel superior a propósito: `config/env.js`
// construye el objeto `config` al importarse, así que asignarlas dentro de un
// hook llegaría tarde para CORS y compañía.
process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'jwt-secret-solo-para-tests-no-usar-en-ningun-entorno-real'
process.env.FRONTEND_URL = 'http://localhost:5173'
process.env.PORT = '0'
delete process.env.RENDER

import { beforeAll, afterEach, afterAll } from 'vitest'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose from 'mongoose'

let mongo

beforeAll(async () => {
  mongo = await MongoMemoryServer.create()
  // `connectDb` lee process.env.URI_DB en el momento de la llamada, así que
  // asignarla acá es suficiente.
  process.env.URI_DB = mongo.getUri('testdb')
  await mongoose.connect(process.env.URI_DB)

  // Construir los índices declarados en los schemas: sin esto no se puede
  // afirmar nada sobre unicidad ni sobre planes de ejecución.
  await Promise.all(
    Object.values(mongoose.models).map((model) => model.init())
  )
})

afterEach(async () => {
  const collections = mongoose.connection.collections
  for (const name of Object.keys(collections)) {
    await collections[name].deleteMany({})
  }
})

afterAll(async () => {
  await mongoose.connection.dropDatabase()
  await mongoose.connection.close()
  await mongo.stop()
})
