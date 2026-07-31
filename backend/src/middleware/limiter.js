import rateLimit from "express-rate-limit";

const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutos
  limit: 15, // 15 intentos
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ success: false, error: "Demasiadas peticiones, por favor, intentalo luego" })
  }
})

const TASK_WRITE_METHODS = new Set(["POST", "PATCH", "DELETE"])

const taskWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60, // Mitigación inicial: 60 escrituras por minuto por usuario autenticado.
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

export { limiter, taskWriteLimiter }