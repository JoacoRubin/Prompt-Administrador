// middleware/proxyChain.js — Sonda de diagnóstico para R-001.
//
// `trust proxy = 2` se fijó por deducción —Cloudflare más el balanceador de
// Render— pero nunca se midió contra la infraestructura real. Si la cadena
// tiene MENOS saltos que eso, `req.ip` termina leyendo una posición de
// X-Forwarded-For que controla el cliente, y el rate limit de `/auth` deja de
// limitar: cualquiera rota su IP aparente y crea invitados sin techo.
//
// El dato que cierra la discusión es cuántas entradas agrega la infraestructura.
// Una request desde un cliente común —que no manda X-Forwarded-For propio— deja
// `forwardedCount` igual a esa cantidad. Con ese número se confirma o se corrige
// el `trust proxy`, y recién ahí se apaga la sonda.
//
// No se loguea ninguna dirección: para contar saltos no hacen falta, y un ERP
// dictado ya acumula bastante PII.

const contarSaltos = (headerValue) => {
  if (typeof headerValue !== "string") return 0

  return headerValue
    .split(",")
    .map((entrada) => entrada.trim())
    .filter((entrada) => entrada.length > 0)
    .length
}

const posicionDesdeLaDerecha = (headerValue, ipResuelta) => {
  if (typeof headerValue !== "string" || !ipResuelta) return null

  const cadena = headerValue
    .split(",")
    .map((entrada) => entrada.trim())
    .filter((entrada) => entrada.length > 0)

  const indice = cadena.lastIndexOf(ipResuelta)
  return indice === -1 ? null : cadena.length - 1 - indice
}

/**
 * @param {object} [options]
 * @param {boolean} [options.enabled] Apagada por defecto: se enciende con LOG_PROXY_CHAIN.
 * @param {number} [options.limit] Muestras a registrar antes de callarse sola.
 * @param {(linea: string) => void} [options.log] Sumidero, inyectable para tests.
 */
export const createProxyChainProbe = ({
  enabled = false,
  limit = 20,
  log = console.log
} = {}) => {
  let registradas = 0

  return (req, _res, next) => {
    if (!enabled || registradas >= limit) return next()

    const forwardedFor = req.headers?.["x-forwarded-for"]
    registradas += 1

    log(JSON.stringify({
      timestamp: new Date().toISOString(),
      event: "proxy_chain_probe",
      forwardedCount: contarSaltos(forwardedFor),
      trustProxy: req.app?.get("trust proxy") ?? null,
      ipsLength: Array.isArray(req.ips) ? req.ips.length : 0,
      resolvedFromRight: posicionDesdeLaDerecha(forwardedFor, req.ip),
      sample: registradas,
      last: registradas >= limit
    }))

    return next()
  }
}
