// Regresión de F1-001 (Alto): el servidor abría el puerto antes de conectar a
// MongoDB y se quedaba vivo sin base. Es un test de PROCESO porque lo que se
// verifica es el arranque completo de index.js, no la app Express aislada.
import { describe, it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const aquí = path.dirname(fileURLToPath(import.meta.url))
const INDEX = path.resolve(aquí, '..', '..', 'src', 'index.js')
const PUERTO = 4699

const puertoAbierto = () => new Promise((resolve) => {
  const socket = net.connect({ port: PUERTO, host: '127.0.0.1' })
  socket.on('connect', () => { socket.destroy(); resolve(true) })
  socket.on('error', () => resolve(false))
  setTimeout(() => { socket.destroy(); resolve(false) }, 500)
})

describe('Arranque sin base de datos [F1-001]', () => {
  it(
    'no abre el listener y termina con código distinto de cero',
    async () => {
      const hijo = spawn(process.execPath, [INDEX], {
        env: {
          ...process.env,
          URI_DB: 'mongodb://127.0.0.1:1/base-inalcanzable',
          JWT_SECRET: 'jwt-secret-solo-para-tests',
          FRONTEND_URL: 'http://localhost:5173',
          PORT: String(PUERTO),
          NODE_ENV: 'test'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      })

      let salida = ''
      hijo.stdout.on('data', (d) => { salida += d })
      hijo.stderr.on('data', (d) => { salida += d })

      // Se sondea el puerto mientras el proceso intenta conectar.
      let seAbrió = false
      const sonda = setInterval(async () => {
        if (await puertoAbierto()) seAbrió = true
      }, 500)

      const resultado = await new Promise((resolve) => {
        let terminó = false
        hijo.on('exit', (code) => {
          terminó = true
          resolve({ code, colgado: false })
        })
        // El timeout de selección de servidor de Mongoose ronda los 30 s.
        setTimeout(() => {
          if (!terminó) {
            hijo.kill('SIGKILL')
            resolve({ code: null, colgado: true })
          }
        }, 75_000)
      })

      clearInterval(sonda)

      expect(seAbrió, 'el puerto NO debe abrirse sin base de datos').toBe(false)
      expect(resultado.colgado, 'el proceso no debe quedar colgado').toBe(false)
      expect(resultado.code).not.toBe(0)
      expect(salida).toContain('conexión a la base de datos fallida')
    },
    90_000
  )
})
