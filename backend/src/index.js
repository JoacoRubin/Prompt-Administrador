// punto de entrada
// archivo que ejecuta servicios

import { connectDb } from "./config/mongo.js"
import { validateEnv, config } from "./config/env.js"
import { createApp } from "./app.js"
import { createSecureServer } from "./config/https.js"

// Validar variables de entorno al iniciar
validateEnv()

const server = createApp()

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
