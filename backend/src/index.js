// punto de entrada
// archivo que ejecuta servicios

import express from "express"
import cors from "cors"
import { connectDb, getDbStatus } from "./config/mongo.js"
import { validateEnv, config } from "./config/env.js"
import { taskRouter } from "./routes/taskRouter.js"
import { logger } from "./middleware/logger.js"
import morgan from "morgan"
import { limiter, taskWriteLimiter } from "./middleware/limiter.js"
import { authRouter } from "./routes/authRouter.js"
import { authMiddleware } from "./middleware/auth.js"

// Middleware de seguridad
import { 
  securityHeaders, 
  mongoSanitization, 
  parameterPollutionProtection,
  customSecurityHeaders 
} from "./middleware/security.js"
import { createSecureServer, forceHttpsMiddleware } from "./config/https.js"

// Validar variables de entorno al iniciar
validateEnv()

const server = express()

if (process.env.RENDER === "true") {
  // Cloudflare y el load balancer de Render agregan dos saltos de proxy.
  server.set("trust proxy", 2)
}

// 🔒 Seguridad: Headers HTTP seguros (helmet)
server.use(securityHeaders)
server.use(customSecurityHeaders)

// 🔒 Seguridad: Forzar HTTPS en producción (deshabilitado - Render maneja HTTPS automáticamente)
// if (config.env === 'production') {
//   server.use(forceHttpsMiddleware)
// }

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

server.use(morgan(logger))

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

server.use("/auth", limiter, authRouter)
server.use("/tasks", authMiddleware, taskWriteLimiter, taskRouter)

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

// Crear servidor con soporte HTTPS si está configurado
const httpServer = createSecureServer(server, config)

const startServer = async () => {
  try {
    await connectDb()

    httpServer.listen(config.port, () => {
      console.log(`\n✅ Servidor corriendo en http://localhost:${config.port}\n`)
    })
  } catch {
    console.error("No se pudo iniciar el servidor: conexión a la base de datos fallida")
    process.exitCode = 1
  }
}

startServer()
