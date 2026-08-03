import { test, expect, installFakeRecognition, registrarEIniciarSesion } from './fixtures/voice.js'

test.describe('Recorrido de dictado por voz', () => {
  test.beforeEach(async ({ page }) => {
    await installFakeRecognition(page)
  })

  // La tarea se crea al TERMINAR el dictado, no en cada resultado del
  // reconocedor. Por eso todos estos recorridos cierran la sesión con el botón
  // de parar, igual que hace una persona.
  const dictarYTerminar = async (page, texto) => {
    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate((t) => window.__dictar(t), texto)
    await page.getByTitle('Detener grabación').click()
  }

  test('login, dictado, tarea creada y persistida en la base', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()

    await page.getByTitle('Iniciar grabación').click()
    await expect(page.getByTitle('Detener grabación')).toBeVisible()

    await page.evaluate(() => window.__dictar('comprar leche en el supermercado'))
    await page.getByTitle('Detener grabación').click()

    // El texto se normaliza: mayúscula inicial y punto final.
    await expect(page.getByText('Comprar leche en el supermercado.')).toBeVisible()
    await expect(page.getByText('Tareas (1)')).toBeVisible()

    // Recargar prueba persistencia real, no estado de React.
    await page.reload()
    await expect(page.getByText('Comprar leche en el supermercado.')).toBeVisible()
  })

  // Regresión del bug reportado: decir "hola cómo estás" creaba cuatro tareas
  // fragmentadas porque cada resultado del reconocedor disparaba su propio POST.
  test('un dictado partido en varios resultados crea UNA sola tarea', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate(() => {
      window.__dictar('hola')
      window.__dictar('cómo estás')
    })
    await page.getByTitle('Detener grabación').click()

    await expect(page.getByText('Hola cómo estás.')).toBeVisible()
    await expect(page.getByText('Tareas (1)')).toBeVisible()
  })

  test('varios dictados seguidos se acumulan', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await dictarYTerminar(page, 'primera tarea dictada')
    await expect(page.getByText('Primera tarea dictada.')).toBeVisible()

    await dictarYTerminar(page, 'segunda tarea dictada')
    await expect(page.getByText('Segunda tarea dictada.')).toBeVisible()

    await expect(page.getByText('Tareas (2)')).toBeVisible()
  })

  test('un dictado demasiado corto no crea nada y no rompe la pantalla', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await dictarYTerminar(page, 'a')

    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
    // La interfaz sigue usable: se puede seguir dictando.
    await dictarYTerminar(page, 'ahora sí una tarea')
    await expect(page.getByText('Ahora sí una tarea.')).toBeVisible()
  })

  test('el botón alterna entre grabar y detener', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()
    await expect(page.getByTitle('Detener grabación')).toBeVisible()

    await page.getByTitle('Detener grabación').click()
    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()
  })
})

test.describe('Fallos del reconocimiento de voz', () => {
  // F1-020 CORREGIDO: antes estos errores sólo llegaban a la consola y la
  // pantalla quedaba muda. Ahora cada fallo se explica y dice qué hacer.

  test('[F1-020 corregido] permiso de micrófono denegado se explica en pantalla', async ({ page }) => {
    await installFakeRecognition(page, { failWith: 'not-allowed' })
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()

    // El botón vuelve solo a su estado inicial…
    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()
    // …y ahora la pantalla dice por qué no se pudo dictar.
    await expect(page.getByRole('alert', { name: /dictado/i })).toContainText(/permiso/i)
    // Lo importante de siempre: la app no queda rota.
    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
  })

  test('[F1-020 corregido] fallo de captura avisa y deja la app usable', async ({ page }) => {
    await installFakeRecognition(page, { failWith: 'audio-capture' })
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()

    await expect(page.getByRole('alert', { name: /dictado/i })).toContainText(/micrófono/i)
    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()
    await expect(page.getByPlaceholder(/Escribe una nueva tarea/)).toBeEnabled()
  })

  test('[F1-020 corregido] error de red avisa y no bloquea la escritura manual', async ({ page }) => {
    await installFakeRecognition(page, { failWith: 'network' })
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()
    await expect(page.getByRole('alert', { name: /dictado/i })).toContainText(/conexión/i)
    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()

    // La vía alternativa sigue funcionando: el usuario no queda varado.
    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('Escrita a mano')
    await page.getByRole('button', { name: 'Agregar' }).click()
    await expect(page.getByText('Escrita a mano')).toBeVisible()
  })

  test('[F1-020 corregido] el aviso se puede cerrar', async ({ page }) => {
    await installFakeRecognition(page, { failWith: 'network' })
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()
    await expect(page.getByRole('alert', { name: /dictado/i })).toBeVisible()

    await page.getByRole('button', { name: /cerrar aviso/i }).click()

    await expect(page.getByRole('alert', { name: /dictado/i })).toHaveCount(0)
  })
})

test.describe('Pérdida de conexión', () => {
  test.beforeEach(async ({ page }) => {
    await installFakeRecognition(page)
  })

  // F1-019 CORREGIDO: antes el POST fallido sólo se logueaba y la tarea dictada
  // desaparecía sin dejar rastro. Ahora se avisa y se puede reintentar.
  test('[F1-019 corregido] si el POST falla, se avisa y no se pierde el texto', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.route('**/tasks', async (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.fallback()
    })

    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate(() => window.__dictar('tarea que se iba a perder'))
    await page.getByTitle('Detener grabación').click()

    const aviso = page.getByRole('alert', { name: /tarea no guardada/i })
    await expect(aviso).toContainText(/no se pudo guardar/i)
    // El texto dictado sigue a la vista: es lo que se va a reintentar.
    await expect(aviso).toContainText('Tarea que se iba a perder.')
    await expect(page.getByRole('button', { name: /reintentar/i })).toBeVisible()
  })

  test('[F1-019 corregido] reintentar recupera la tarea cuando vuelve la red', async ({ page }) => {
    await registrarEIniciarSesion(page)

    let cortar = true
    await page.route('**/tasks', async (route) => {
      if (route.request().method() === 'POST' && cortar) return route.abort('failed')
      return route.fallback()
    })

    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate(() => window.__dictar('tarea recuperada'))
    await page.getByTitle('Detener grabación').click()
    await expect(page.getByRole('alert', { name: /tarea no guardada/i })).toBeVisible()

    cortar = false
    // Sin esperar: el reintento inmediato del mismo texto no lo puede comer la
    // ventana de deduplicación, o el botón no serviría para nada.
    await page.getByRole('button', { name: /reintentar/i }).click()

    await expect(page.getByText('Tarea recuperada.')).toBeVisible()
    await expect(page.getByText('Tareas (1)')).toBeVisible()
    await expect(page.getByRole('alert', { name: /tarea no guardada/i })).toHaveCount(0)
  })

  test('[F1-019 corregido] descartar cierra el aviso sin crear la tarea', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.route('**/tasks', async (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.fallback()
    })

    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate(() => window.__dictar('tarea descartada'))
    await page.getByTitle('Detener grabación').click()
    await expect(page.getByRole('alert', { name: /tarea no guardada/i })).toBeVisible()

    await page.getByRole('button', { name: /descartar/i }).click()

    await expect(page.getByRole('alert', { name: /tarea no guardada/i })).toHaveCount(0)
    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
  })

  test('se recupera al restablecerse la conexión', async ({ page }) => {
    await registrarEIniciarSesion(page)

    let cortar = true
    await page.route('**/tasks', async (route) => {
      if (route.request().method() === 'POST' && cortar) return route.abort('failed')
      return route.fallback()
    })

    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate(() => window.__dictar('primer intento fallido'))
    await page.getByTitle('Detener grabación').click()
    await page.waitForTimeout(300)
    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()

    cortar = false
    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate(() => window.__dictar('segundo intento con red'))
    await page.getByTitle('Detener grabación').click()
    await expect(page.getByText('Segundo intento con red.')).toBeVisible()
  })
})

test.describe('Sin soporte de Web Speech', () => {
  // F1-020 CORREGIDO: el hook siempre expuso isSupported, pero Home lo ignoraba
  // y dejaba un botón que no hacía absolutamente nada.
  test('[F1-020 corregido] el botón se deshabilita y se explica por qué', async ({ page }) => {
    await page.addInitScript(() => {
      delete window.SpeechRecognition
      delete window.webkitSpeechRecognition
    })

    await registrarEIniciarSesion(page)

    const boton = page.getByTitle(/no soporta/i)
    await expect(boton).toBeVisible()
    await expect(boton).toBeDisabled()
    await expect(page.getByText(/no soporta el dictado por voz/i)).toBeVisible()

    // La vía alternativa queda a mano.
    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('Escrita a mano')
    await page.getByRole('button', { name: 'Agregar' }).click()
    await expect(page.getByText('Escrita a mano')).toBeVisible()
  })
})
