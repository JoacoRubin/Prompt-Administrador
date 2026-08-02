// La puerta de entrada sin cuenta. Lo que importa acá no es el botón: es que el
// token que devuelve /auth/guest quede guardado igual que el de un login normal,
// porque de ese token sale el userId con el que el backend aísla las tareas.
import { describe, it, expect } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { AuthPage } from '../../src/pages/AuthPage.jsx'
import { server, API } from '../mocks/server.js'

const renderAuthPage = () => render(
  <MemoryRouter initialEntries={['/auth']}>
    <Routes>
      <Route path="/auth" element={<AuthPage />} />
      <Route path="/mis-tareas" element={<div>pantalla de tareas</div>} />
    </Routes>
  </MemoryRouter>
)

const botónInvitado = () => screen.getByRole('button', { name: /probar sin cuenta/i })

describe('AuthPage · sesión de invitado', () => {
  it('ofrece probar la app sin registrarse', () => {
    renderAuthPage()

    expect(botónInvitado()).toBeInTheDocument()
  })

  it('avisa que la sesión es temporal', () => {
    renderAuthPage()

    expect(screen.getByText(/temporal/i)).toBeInTheDocument()
  })

  it('guarda el token del invitado y entra a la app', async () => {
    const user = userEvent.setup()
    renderAuthPage()

    await user.click(botónInvitado())

    await waitFor(() => {
      expect(screen.getByText('pantalla de tareas')).toBeInTheDocument()
    })
    expect(localStorage.getItem('token')).toEqual(expect.any(String))
  })

  it('persiste el usuario marcado como invitado', async () => {
    const user = userEvent.setup()
    renderAuthPage()

    await user.click(botónInvitado())

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem('user')).isGuest).toBe(true)
    })
  })

  it('muestra el error del servidor y no entra si el backend rechaza', async () => {
    server.use(
      http.post(`${API}/auth/guest`, () => HttpResponse.json(
        { success: false, error: 'Demasiadas sesiones de invitado desde esta red, por favor, intentalo luego' },
        { status: 429 }
      ))
    )
    const user = userEvent.setup()
    renderAuthPage()

    await user.click(botónInvitado())

    await waitFor(() => {
      expect(screen.getByText(/demasiadas sesiones de invitado/i)).toBeInTheDocument()
    })
    expect(localStorage.getItem('token')).toBeNull()
    expect(screen.queryByText('pantalla de tareas')).not.toBeInTheDocument()
  })

  // Cada click es un usuario nuevo en la base. Sin bloqueo, un doble click
  // impaciente ya consume dos de las diez sesiones que permite el rate limit.
  it('se deshabilita mientras la petición está en vuelo', async () => {
    let llamadas = 0
    server.use(
      http.post(`${API}/auth/guest`, async () => {
        llamadas += 1
        await new Promise((resolve) => setTimeout(resolve, 50))
        return HttpResponse.json({ success: false, error: 'no importa' }, { status: 500 })
      })
    )
    const user = userEvent.setup()
    renderAuthPage()

    await user.click(botónInvitado())
    expect(botónInvitado()).toBeDisabled()

    await waitFor(() => expect(botónInvitado()).toBeEnabled())
    expect(llamadas).toBe(1)
  })

  it('no rompe el login normal', async () => {
    renderAuthPage()

    expect(screen.getByRole('button', { name: /iniciar sesión/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/correo electrónico/i)).toBeInTheDocument()
  })
})
