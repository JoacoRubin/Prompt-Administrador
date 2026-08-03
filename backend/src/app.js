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
    // Cloudflare y el load balancer de Render agregan dos saltos de proxy.
    // OJO (R-001): este 2 está deducido, no medido. Si la cadena real tiene
    // menos saltos, `req.ip` lee una posición que controla el cliente y el rate
    // limit de /auth se vuelve evadible. Para medirlo, desplegar con
    // LOG_PROXY_CHAIN=true y leer `forwardedCount` de una request normal.
    server.set("trust proxy", 2)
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
