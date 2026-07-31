import { test as base, expect } from '@playwright/test'

/**
 * Instala un SpeechRecognition determinista ANTES de que cargue la app.
 *
 * Por qué un stub y no audio real: Chromium headless no lleva el servicio de
 * transcripción de Google, así que `--use-file-for-fake-audio-capture` alimenta
 * getUserMedia pero la Web Speech API no devuelve texto. Además esta app nunca
 * llama a getUserMedia: delega todo en SpeechRecognition. Ver e2e/README.md.
 */
export const installFakeRecognition = async (page, { failWith = null } = {}) => {
  await page.addInitScript(({ failWith }) => {
    class FakeSpeechRecognition {
      constructor () {
        this.lang = 'es-AR'
        this.continuous = false
        this.interimResults = false
        this.onresult = null
        this.onerror = null
        this.onend = null
        window.__RECOGNITION__ = this
      }

      start () {
        window.__RECOGNITION_STARTED__ = (window.__RECOGNITION_STARTED__ ?? 0) + 1

        if (failWith) {
          // El navegador reporta el fallo de forma asíncrona, igual que el real.
          setTimeout(() => {
            this.onerror?.({ error: failWith })
            this.onend?.()
          }, 10)
        }
      }

      stop () { this.onend?.() }
      abort () { this.onend?.() }
    }

    window.SpeechRecognition = FakeSpeechRecognition
    window.webkitSpeechRecognition = FakeSpeechRecognition

    // Puente para que el test dispare una transcripción concreta.
    window.__dictar = (transcript, isFinal = true) => {
      const rec = window.__RECOGNITION__
      if (!rec?.onresult) throw new Error('El reconocedor todavía no está listo')
      const alternativas = [{ transcript }]
      alternativas.isFinal = isFinal
      rec.onresult({ results: [alternativas], resultIndex: 0 })
    }
  }, { failWith })
}

/** Registra una cuenta nueva y deja la sesión iniciada en /mis-tareas. */
export const registrarEIniciarSesion = async (page) => {
  const sufijo = `${Date.now()}${Math.floor(Math.random() * 10000)}`
  const cuenta = {
    username: `e2e${sufijo}`,
    email: `e2e${sufijo}@example.invalid`,
    password: 'PasswordE2E123'
  }

  await page.goto('/auth')

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Registro' }).click()
  await page.getByLabel('Nombre de Usuario').fill(cuenta.username)
  await page.getByLabel('Correo Electrónico').fill(cuenta.email)
  await page.getByLabel('Contraseña').fill(cuenta.password)
  await page.getByRole('button', { name: 'Registrarse' }).click()

  await expect(page.getByRole('button', { name: 'Iniciar Sesión' })).toBeVisible()
  await page.getByLabel('Correo Electrónico').fill(cuenta.email)
  await page.getByLabel('Contraseña').fill(cuenta.password)
  await page.getByRole('button', { name: 'Iniciar Sesión' }).click()

  await expect(page.getByRole('heading', { name: /Mis Tareas/ })).toBeVisible()
  return cuenta
}

export const test = base
export { expect }
