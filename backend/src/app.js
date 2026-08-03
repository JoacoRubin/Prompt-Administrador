// app.js - Construcción de la aplicación Express, sin abrir puerto ni conectar a la base.
// index.js sigue siendo el composition root: valida entorno, conecta Mongo y escucha.
// Separarlos permite ejercer la app real desde tests sin levantar un servidor.

import express from "express"
import cors from "cors"
import morgan from "morgan"
import { getDbStatus } from "./config/mongo.js"
import { config } from "./config/env.js"
import { taskRouter } from "./routes/taskRouter.js"
import { authRouter } from "./routes/authRouter.js"
import { logger } from "./middleware/logger.js"
import { createProxyChainProbe } from "./middleware/proxyChain.js"
import { ensureBodyObject, jsonErrorHandler } from "./middleware/errorContract.js"
import { createAuthLimiter, createGuestLimiter, createTaskWriteLimiter } from "./middleware/limiter.js"
import { authMiddleware } from "./middleware/auth.js"
import {
  securityHeaders,
  mongoSanitization,
  parameterPollutionProtection,
  customSecurityHeaders
} from "./middleware/security.js"

/**
 * @param {object} [options]
 * @param {boolean} [options.logging] Registro HTTP por morgan. Se apaga en tests para no ensuciar la salida.
 * @param {object} [options.authLimit] Override de la ventana/límite de /auth.
 * @param {object} [options.guestLimit] Override de la ventana/límite de /auth/guest.
 * @param {object} [options.taskWriteLimit] Override de la ventana/límite de escrituras de tareas.
 */
export const createApp = ({ logging = true, authLimit, guestLimit, taskWriteLimit } = {}) => {
  const server = express()

  if (process.env.RENDER === "true") {
    // R-001 CERRADO. Este 3 está MEDIDO, no deducido: siete muestras
    // consecutivas de la sonda `proxy_chain_probe` contra el Render real el
    // 2026-08-03, todas con forwardedCount 3 y sin variación entre requests.
    //
    // Sin X-Forwarded-For del cliente, la infraestructura agrega tres entradas:
    // [IP-del-cliente, proxy-1, proxy-2]. El 2 anterior hacía que Express
    // resolviera `proxy-1` —la MISMA dirección para todos los clientes—, así
    // que el límite de /auth era global en lugar de por cliente: un solo
    // abusador dejaba a todos los demás sin poder iniciar sesión.
    //
    // Un valor MAYOR a 3 sí sería peligroso: alcanzaría posiciones que el
    // cliente puede inyectar y volvería el límite evadible. Por eso el test de
    // regresión fija el número exacto y no un rango.
    server.set("trust proxy", 3)
  }

  // Sonda de diagnóstico de R-001. Apagada salvo que se la encienda a propósito,
  // y aun encendida se calla sola después de unas pocas muestras.
  server.use(createProxyChainProbe({
    enabled: process.env.LOG_PROXY_CHAIN === "true"
  }))

  // 🔒 Seguridad: Headers HTTP seguros (helmet)
  server.use(securityHeaders)
  server.use(customSecurityHeaders)

  // Configuración de CORS
  server.use(cors({
    origin: ['http://localhost:5173', 'http://127.0.0.1:5173', config.frontendUrl],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization']
  }))

  // Parsing con límites de seguridad
  server.use(express.json({ limit: '10kb' }))
  server.use(express.urlencoded({ extended: true, limit: '10kb' }))

  // Va INMEDIATAMENTE después de los parsers: si se monta más abajo, el fallo
  // de parseo ya salió como HTML por el handler por defecto de Express (F1-005).
  server.use(jsonErrorHandler)
  server.use(ensureBodyObject)

  // 🔒 Seguridad: Rechazo de operadores NoSQL después de parsear la entrada
  server.use(mongoSanitization)

  // 🔒 Seguridad: Protección contra Parameter Pollution
  server.use(parameterPollutionProtection)

  if (logging) {
    server.use(morgan(logger))
  }

  server.get("/", (req, res) => {
    const db = getDbStatus()

    if (db.state === 1) {
      return res.status(200).json({
        success: true,
        message: "API Tasks funcionando correctamente",
        database: db.status
      })
    }

    return res.status(503).json({
      success: false,
      message: "API disponible pero la base de datos no está conectada",
      database: db.status
    })
  })

  // Va montado ANTES del router para que el tope de invitados se evalúe primero.
  // Ambos límites aplican sobre /auth/guest; el más estricto muerde antes.
  server.use("/auth/guest", createGuestLimiter(guestLimit))
  server.use("/auth", createAuthLimiter(authLimit), authRouter)
  server.use("/tasks", authMiddleware, createTaskWriteLimiter(taskWriteLimit), taskRouter)

  server.use((req, res) => {
    res.status(404).json({
      success: false,
      error: {
        message: "Ruta no encontrada",
        path: req.originalUrl,
        method: req.method
      }
    })
  })

  return server
}
