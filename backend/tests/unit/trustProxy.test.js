// Regresión de R-001 (Alto). El valor de `trust proxy` decide qué entrada de
// X-Forwarded-For se convierte en `req.ip`, que es la clave del rate limiter de
// /auth. Estuvo fijado en 2 por deducción, nunca medido, y nadie lo notó porque
// ningún test lo fijaba. Este test existe para que no vuelva a pasar.
//
// Medición real contra Render, 2026-08-03, siete muestras consecutivas de la
// sonda `proxy_chain_probe` entrando por el edge público:
//
//   forwardedCount: 3   ipsLength: 2   resolvedFromRight: 1
//
// La infraestructura agrega 3 entradas cuando el cliente no manda ninguna:
// [IP-del-cliente, proxy-1, proxy-2]. Con `trust proxy = 2` Express resolvía
// `proxy-1` —una dirección compartida por TODOS los clientes—, así que el
// límite de /auth era global en vez de por cliente. Con 3 resuelve la IP real.
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { createApp } from "../../src/app.js"

const SALTOS_MEDIDOS_EN_RENDER = 3

describe("trust proxy [R-001]", () => {
  let renderOriginal

  beforeEach(() => {
    renderOriginal = process.env.RENDER
  })

  afterEach(() => {
    if (renderOriginal === undefined) delete process.env.RENDER
    else process.env.RENDER = renderOriginal
  })

  it("usa los saltos medidos contra Render, no un número deducido", () => {
    process.env.RENDER = "true"

    const app = createApp({ logging: false })

    expect(app.get("trust proxy")).toBe(SALTOS_MEDIDOS_EN_RENDER)
  })

  // Con el valor exacto de saltos, un X-Forwarded-For inyectado por el cliente
  // queda a la IZQUIERDA de lo que Express recorre: nunca llega a leerlo. Un
  // valor MAYOR sí lo alcanzaría, y ahí el límite se volvería evadible.
  it("no confía en más saltos de los medidos", () => {
    process.env.RENDER = "true"

    const app = createApp({ logging: false })

    expect(app.get("trust proxy")).toBeLessThanOrEqual(SALTOS_MEDIDOS_EN_RENDER)
  })

  it("fuera de Render no confía en ningún proxy", () => {
    delete process.env.RENDER

    const app = createApp({ logging: false })

    // Express trae `trust proxy` desactivado por defecto: sin proxy adelante,
    // confiar en X-Forwarded-For sería regalar la clave del limiter.
    expect(app.get("trust proxy")).toBeFalsy()
  })

  it("tampoco confía si RENDER trae cualquier otro valor", () => {
    process.env.RENDER = "false"

    const app = createApp({ logging: false })

    expect(app.get("trust proxy")).toBeFalsy()
  })
})
