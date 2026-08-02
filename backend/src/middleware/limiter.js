import rateLimit from "express-rate-limit";

// Fábricas en vez de singletons: cada app construida obtiene su propio store.
// En producción se construye una sola app, así que el comportamiento es el mismo;
// en tests evita que el contador se filtre entre archivos.

/**
 * Permite relajar los límites en entornos de prueba sin tocar los valores de
 * producción, que siguen siendo los que se aplican cuando la variable no está.
 */
const desdeEnv = (nombre, porDefecto) => {
  const valor = Number.parseInt(process.env[nombre], 10)
  return Number.isInteger(valor) && valor > 0 ? valor : porDefecto
}

const createAuthLimiter = ({
  windowMs = 10 * 60 * 1000,
  limit = desdeEnv('AUTH_RATE_LIMIT_MAX', 15)
} = {}) => rateLimit({
  windowMs, // 10 minutos
  limit,    // 15 intentos
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ success: false, error: "Demasiadas peticiones, por favor, intentalo luego" })
  }
})

/**
 * Límite propio, más estricto que el de /auth, para la creación de invitados.
 *
 * /auth/login y /auth/register exigen credenciales o un email válido; /auth/guest
 * no exige nada. Sin un tope propio, cada request es un usuario nuevo en la base
 * gratis. 10 por hora alcanzan de sobra para cualquier persona que prueba la app.
 */
const createGuestLimiter = ({
  windowMs = 60 * 60 * 1000,
  limit = desdeEnv('GUEST_RATE_LIMIT_MAX', 10)
} = {}) => rateLimit({
  windowMs,
  limit,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      error: "Demasiadas sesiones de invitado desde esta red, por favor, intentalo luego"
    })
  }
})

const TASK_WRITE_METHODS = new Set(["POST", "PATCH", "DELETE"])

const createTaskWriteLimiter = ({
  windowMs = 60 * 1000,
  limit = desdeEnv('TASK_WRITE_RATE_LIMIT_MAX', 60)
} = {}) => rateLimit({
  windowMs,
  limit, // Mitigación inicial: 60 escrituras por minuto por usuario autenticado.
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !TASK_WRITE_METHODS.has(req.method),
  keyGenerator: (req) => String(req.user.id),
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      error: "Demasiadas escrituras de tareas, por favor, intentalo luego"
    })
  }
})

export { createAuthLimiter, createGuestLimiter, createTaskWriteLimiter }
