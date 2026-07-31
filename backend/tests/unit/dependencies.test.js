// Regresión de F2-002 (Alto): express-rate-limit 8.2.1 colapsaba las IPv4
// mapeadas a IPv6 en un mismo bucket, permitiendo que un cliente provocara 429
// para todos los demás. Un `npm update` descuidado podría revertirlo, así que
// el piso de versión queda fijado por un test.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const aquí = path.dirname(fileURLToPath(import.meta.url))
const raízBackend = path.resolve(aquí, '..', '..')

const leerJson = (relativo) =>
  JSON.parse(readFileSync(path.join(raízBackend, relativo), 'utf8'))

/** Compara versiones semver simples: -1, 0 o 1. */
const comparar = (a, b) => {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0) ? 1 : -1
  }
  return 0
}

describe('Dependencias con advisory conocido [F2-002]', () => {
  it('el lockfile fija express-rate-limit 8.2.2 o superior', () => {
    const lock = leerJson('package-lock.json')
    const instalada = lock.packages['node_modules/express-rate-limit'].version

    expect(
      comparar(instalada, '8.2.2') >= 0,
      `express-rate-limit ${instalada} es vulnerable a GHSA-46wh-pxpv-q5gq (afecta >=8.2.0 <8.2.2)`
    ).toBe(true)
  })

  it('el manifiesto no permite volver a un rango vulnerable', () => {
    const pkg = leerJson('package.json')
    const rango = pkg.dependencies['express-rate-limit']

    expect(rango).toBeDefined()
    expect(comparar(rango.replace(/^[\^~]/, ''), '8.2.2') >= 0).toBe(true)
  })

  it('mongodb-memory-server sigue siendo sólo dependencia de desarrollo', () => {
    const pkg = leerJson('package.json')

    expect(pkg.devDependencies).toHaveProperty('mongodb-memory-server')
    expect(pkg.dependencies).not.toHaveProperty('mongodb-memory-server')
  })

  it('no se agregaron dependencias de producción sin querer', () => {
    const pkg = leerJson('package.json')

    // Snapshot explícito: si alguien suma una dependencia de runtime, este test
    // obliga a actualizarlo y a justificarla en la revisión.
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      'bcryptjs',
      'cors',
      'express',
      'express-mongo-sanitize',
      'express-rate-limit',
      'helmet',
      'hpp',
      'jsonwebtoken',
      'mongoose',
      'morgan',
      'nodemailer',
      'xss-clean'
    ])
  })
})
