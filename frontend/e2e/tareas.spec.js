import { test, expect, installFakeRecognition, registrarEIniciarSesion } from './fixtures/voice.js'

test.beforeEach(async ({ page }) => {
  await installFakeRecognition(page)
})

test.describe('CRUD de tareas contra el backend real', () => {
  test('crear por texto, completar, editar y borrar', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('Pagar la factura de luz')
    await page.getByRole('button', { name: 'Agregar' }).click()
    await expect(page.getByText('Pagar la factura de luz')).toBeVisible()

    await page.getByTitle('Marcar como completada').click()
    await expect(page.getByTitle('Marcar como pendiente')).toBeVisible()

    await page.getByTitle('Editar tarea').click()
    const input = page.locator('.task-card input.task-input')
    await input.fill('Pagar la factura de gas')
    await input.press('Enter')
    await expect(page.getByText('Pagar la factura de gas')).toBeVisible()

    await page.getByTitle('Eliminar tarea').click()
    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
  })

  test('los cambios sobreviven a una recarga', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('Sobrevive al refresh')
    await page.getByRole('button', { name: 'Agregar' }).click()
    await expect(page.getByText('Sobrevive al refresh')).toBeVisible()

    await page.reload()
    await expect(page.getByText('Sobrevive al refresh')).toBeVisible()
  })

  test('no crea tareas vacías', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('   ')
    await page.getByRole('button', { name: 'Agregar' }).click()

    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
  })

  test('el borrado masivo vacía la lista', async ({ page }) => {
    await registrarEIniciarSesion(page)

    for (const texto of ['Una', 'Dos', 'Tres']) {
      await page.getByPlaceholder(/Escribe una nueva tarea/).fill(texto)
      await page.getByRole('button', { name: 'Agregar' }).click()
      await expect(page.getByText(texto, { exact: true })).toBeVisible()
    }
    await expect(page.getByText('Tareas (3)')).toBeVisible()

    await page.getByRole('button', { name: 'Eliminar Todas' }).click()
    await page.locator('.modal-content').getByRole('button', { name: 'Eliminar Todas' }).click()

    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
  })

  test('se puede cancelar el borrado masivo', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('No me borres')
    await page.getByRole('button', { name: 'Agregar' }).click()
    await expect(page.getByText('No me borres')).toBeVisible()

    await page.getByRole('button', { name: 'Eliminar Todas' }).click()
    await page.getByRole('button', { name: 'Cancelar' }).click()

    await expect(page.getByText('No me borres')).toBeVisible()
  })
})

test.describe('Aislamiento entre cuentas', () => {
  test('una cuenta nueva no ve las tareas de la anterior', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByPlaceholder(/Escribe una nueva tarea/).fill('Secreto de la primera cuenta')
    await page.getByRole('button', { name: 'Agregar' }).click()
    await expect(page.getByText('Secreto de la primera cuenta')).toBeVisible()

    await page.getByRole('button', { name: 'Cerrar sesión' }).click()
    await expect(page.getByRole('button', { name: 'Iniciar Sesión' })).toBeVisible()

    await registrarEIniciarSesion(page)

    await expect(page.getByText(/No hay tareas aún/)).toBeVisible()
    await expect(page.getByText('Secreto de la primera cuenta')).toHaveCount(0)
  })
})

test.describe('Sesión', () => {
  test('sin token, una ruta protegida redirige a /auth', async ({ page }) => {
    await page.goto('/mis-tareas')

    await expect(page.getByRole('button', { name: 'Iniciar Sesión' })).toBeVisible()
  })

  test('cerrar sesión limpia las credenciales del navegador', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.getByRole('button', { name: 'Cerrar sesión' }).click()
    await expect(page.getByRole('button', { name: 'Iniciar Sesión' })).toBeVisible()

    const token = await page.evaluate(() => localStorage.getItem('token'))
    expect(token).toBeNull()
  })

  test('un token vencido manda de vuelta al login', async ({ page }) => {
    await registrarEIniciarSesion(page)

    await page.evaluate(() => {
      const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '')
      const vencido = Math.floor(Date.now() / 1000) - 3600
      localStorage.setItem(
        'token',
        `${b64({ alg: 'HS256' })}.${b64({ id: 'x', exp: vencido })}.firma`
      )
    })

    await page.reload()
    await expect(page.getByRole('button', { name: 'Iniciar Sesión' })).toBeVisible()
  })
})
