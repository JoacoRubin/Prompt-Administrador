// Levanta el backend REAL contra una MongoDB efímera en memoria, para que los
// E2E corran contra la aplicación de verdad y no contra un doble.
// Vive dentro de backend/ a propósito: así resuelve sus propias dependencias.
import { MongoMemoryServer } from 'mongodb-memory-server'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const aquí = path.dirname(fileURLToPath(import.meta.url))
const indexPath = path.join(aquí, '..', 'src', 'index.js')

const mongo = await MongoMemoryServer.create()

process.env.URI_DB = mongo.getUri('e2edb')
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'jwt-secret-solo-para-e2e-local'
// Debe coincidir EXACTO con el origen desde el que se sirve la SPA: el CORS
// del backend usa una allowlist, no un comodín.
process.env.FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:4701'
process.env.PORT = process.env.PORT ?? '4700'
process.env.NODE_ENV = 'test'

// Cada test E2E registra e inicia sesión: con el límite productivo de 15 por
// ventana, la suite se autobloquea a partir del octavo test. El rate limiting
// con valores reales se verifica en la suite de integración, no acá.
process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX ?? '100000'
process.env.TASK_WRITE_RATE_LIMIT_MAX = process.env.TASK_WRITE_RATE_LIMIT_MAX ?? '100000'

const cerrar = async () => {
  await mongo.stop().catch(() => {})
  process.exit(0)
}
process.on('SIGINT', cerrar)
process.on('SIGTERM', cerrar)

console.log(`[e2e] MongoDB en memoria: ${process.env.URI_DB}`)
await import(pathToFileURL(indexPath).href)
