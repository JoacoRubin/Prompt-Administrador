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
  // Hallazgo F1-020, Medio, ABIERTO: los errores del reconocedor sólo llegan a
  // la consola. Estos tests documentan que hoy NO hay mensaje para el usuario.
  // Cuando se corrija F1-020, van a fallar y habrá que actualizarlos a conciencia.

  test('[F1-020 abierto] permiso de micrófono denegado no muestra explicación', async ({ page }) => {
    await installFakeRecognition(page, { failWith: 'not-allowed' })
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()

    // El botón vuelve solo a su estado inicial…
    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()
    // …pero la pantalla no explica nada. Se afirma la carencia, no se la aplaude.
    await expect(page.getByText(/micrófono|permiso|denegad/i)).toHaveCount(0)
    // Lo importante: la app no queda rota.
    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
  })

  test('[F1-020 abierto] fallo de captura de audio deja la app usable', async ({ page }) => {
    await installFakeRecognition(page, { failWith: 'audio-capture' })
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()

    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()
    await expect(page.getByPlaceholder(/Escribe una nueva tarea/)).toBeEnabled()
  })

  test('[F1-020 abierto] error de red del reconocedor no bloquea la escritura manual', async ({ page }) => {
    await installFakeRecognition(page, { failWith: 'network' })
    await registrarEIniciarSesion(page)

    await page.getByTitle('Iniciar grabación').click()
    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()

    // La vía alternativa sigue funcionando: el usuario no queda varado.
    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('Escrita a mano')
    await page.getByRole('button', { name: 'Agregar' }).click()
    await expect(page.getByText('Escrita a mano')).toBeVisible()
  })
})

test.describe('Pérdida de conexión', () => {
  test.beforeEach(async ({ page }) => {
    await installFakeRecognition(page)
  })

  // Hallazgo F1-019, Medio, ABIERTO: el POST fallido sólo se loguea. No hay
  // estado de error ni reintento visible para el usuario.
  test('[F1-019 abierto] si el POST falla, la tarea dictada se pierde en silencio', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.route('**/tasks', async (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.fallback()
    })

    await page.getByTitle('Iniciar grabación').click()
    await page.evaluate(() => window.__dictar('tarea que se va a perder'))
    await page.getByTitle('Detener grabación').click()

    await page.waitForTimeout(500)

    // Ni la tarea ni un aviso de error.
    await expect(page.getByText('Tarea que se va a perder.')).toHaveCount(0)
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
  // Hallazgo F1-020: el hook expone isSupported pero Home lo ignora.
  test('[F1-020 abierto] el botón sigue habilitado aunque no haya soporte', async ({ page }) => {
    await page.addInitScript(() => {
      delete window.SpeechRecognition
      delete window.webkitSpeechRecognition
    })

    await registrarEIniciarSesion(page)

    // Presente y clickeable, pero no hace nada.
    const boton = page.getByTitle('Iniciar grabación')
    await expect(boton).toBeVisible()
    await expect(boton).toBeEnabled()

    await boton.click()
    await expect(page.getByTitle('Iniciar grabación')).toBeVisible()
  })
})
