import { describe, it, expect, vi } from "vitest"
import { createProxyChainProbe } from "../../src/middleware/proxyChain.js"

/**
 * Sonda para R-001. `trust proxy = 2` se fijó por deducción, nunca se midió.
 * Si la cadena real de Render tiene MENOS de 2 saltos, `req.ip` lee una posición
 * de X-Forwarded-For que controla el cliente y el rate limit se vuelve evadible.
 *
 * El dato que resuelve la duda es cuántas entradas agrega la infraestructura:
 * una request desde un cliente común (sin X-Forwarded-For propio) deja
 * `forwardedCount` == esa cantidad. Eso es lo que hay que loguear.
 */
const fakeReq = ({ forwardedFor, ip = "203.0.113.9", ips = [], trustProxy = 2 } = {}) => ({
  headers: forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor },
  ip,
  ips,
  app: { get: (clave) => (clave === "trust proxy" ? trustProxy : undefined) }
})

const correr = (middleware, req) => {
  const next = vi.fn()
  middleware(req, {}, next)
  return next
}

describe("createProxyChainProbe", () => {
  it("no loguea nada cuando está apagada", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: false, log })

    const next = correr(middleware, fakeReq({ forwardedFor: "1.1.1.1, 2.2.2.2" }))

    expect(log).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
  })

  it("siempre continúa la cadena, encendida o apagada", () => {
    const middleware = createProxyChainProbe({ enabled: true, log: vi.fn() })

    expect(correr(middleware, fakeReq())).toHaveBeenCalledOnce()
  })

  it("cuenta los saltos que agrega la infraestructura", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log })

    correr(middleware, fakeReq({ forwardedFor: "1.1.1.1, 2.2.2.2, 3.3.3.3" }))

    expect(log).toHaveBeenCalledOnce()
    const registro = JSON.parse(log.mock.calls[0][0])
    expect(registro.event).toBe("proxy_chain_probe")
    expect(registro.forwardedCount).toBe(3)
  })

  it("informa cero saltos cuando no hay X-Forwarded-For", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log })

    correr(middleware, fakeReq({ forwardedFor: undefined }))

    expect(JSON.parse(log.mock.calls[0][0]).forwardedCount).toBe(0)
  })

  it("tolera espacios y entradas vacías en la cadena", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log })

    correr(middleware, fakeReq({ forwardedFor: " 1.1.1.1 ,, 2.2.2.2 , " }))

    expect(JSON.parse(log.mock.calls[0][0]).forwardedCount).toBe(2)
  })

  it("registra el trust proxy vigente, para poder compararlo", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log })

    correr(middleware, fakeReq({ forwardedFor: "1.1.1.1", trustProxy: 2 }))

    expect(JSON.parse(log.mock.calls[0][0]).trustProxy).toBe(2)
  })

  // La posición desde la derecha es lo que dice si `trust proxy` acertó: con
  // trust proxy = n, Express debería resolver el salto n-ésimo desde la derecha.
  it("informa en qué posición de la cadena quedó la IP resuelta", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log })

    correr(middleware, fakeReq({
      forwardedFor: "9.9.9.9, 8.8.8.8, 7.7.7.7",
      ip: "8.8.8.8"
    }))

    // "8.8.8.8" es el segundo desde la derecha, índice 1.
    expect(JSON.parse(log.mock.calls[0][0]).resolvedFromRight).toBe(1)
  })

  it("informa null si la IP resuelta no está en la cadena", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log })

    correr(middleware, fakeReq({ forwardedFor: "9.9.9.9", ip: "203.0.113.9" }))

    expect(JSON.parse(log.mock.calls[0][0]).resolvedFromRight).toBeNull()
  })

  // Un ERP dictado ya tiene bastante PII. Para contar saltos no hacen falta
  // direcciones, así que no se loguea ninguna.
  it("NO loguea direcciones IP", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log })

    correr(middleware, fakeReq({
      forwardedFor: "198.51.100.7, 203.0.113.4",
      ip: "198.51.100.7",
      ips: ["198.51.100.7", "203.0.113.4"]
    }))

    const linea = log.mock.calls[0][0]
    expect(linea).not.toContain("198.51.100.7")
    expect(linea).not.toContain("203.0.113.4")
  })

  // Se enciende para diagnosticar, no para vivir prendida. Que se corte sola
  // evita que alguien la deje activa y llene el log del proveedor.
  it("deja de loguear después del límite de muestras", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log, limit: 3 })

    for (let i = 0; i < 10; i += 1) {
      correr(middleware, fakeReq({ forwardedFor: "1.1.1.1" }))
    }

    expect(log).toHaveBeenCalledTimes(3)
  })

  it("avisa en la última muestra que se apaga", () => {
    const log = vi.fn()
    const middleware = createProxyChainProbe({ enabled: true, log, limit: 2 })

    correr(middleware, fakeReq())
    correr(middleware, fakeReq())

    expect(JSON.parse(log.mock.calls[0][0]).last).toBe(false)
    expect(JSON.parse(log.mock.calls[1][0]).last).toBe(true)
  })
})
