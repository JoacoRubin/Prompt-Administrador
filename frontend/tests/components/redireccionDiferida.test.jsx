// F3-008: dos pantallas programan una redirección con setTimeout y nunca la
// limpian. Si la persona se va antes de que dispare, el timer sobrevive al
// desmontaje y navega igual: te saca de donde estabas, sin que hayas pedido
// nada. Es una fuga chica con un efecto visible y muy difícil de reproducir.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { server, API } from '../mocks/server.js'

const navigate = vi.fn()

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => navigate
}))

const { default: VerifyEmail } = await import('../../src/pages/VerifyEmail.jsx')
const { default: ResetPassword } = await import('../../src/pages/ResetPassword.jsx')

const renderEnRuta = (Componente, patron, ruta) => render(
  <MemoryRouter initialEntries={[ruta]}>
    <Routes>
      <Route path={patron} element={<Componente />} />
    </Routes>
  </MemoryRouter>
)

describe('redirección diferida [F3-008]', () => {
  beforeEach(() => {
    navigate.mockClear()
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('VerifyEmail', () => {
    beforeEach(() => {
      server.use(http.get(`${API}/auth/verify-email/:token`, () =>
        HttpResponse.json({ success: true, message: 'Email verificado' })))
    })

    it('redirige sola cuando la persona se queda', async () => {
      renderEnRuta(VerifyEmail, '/verify-email/:token', '/verify-email/abc123')
      await screen.findByText(/Email verificado/)

      await vi.advanceTimersByTimeAsync(3000)

      expect(navigate).toHaveBeenCalledWith('/auth')
    })

    it('[F3-008 corregido] NO redirige si la persona ya se fue', async () => {
      const { unmount } = renderEnRuta(VerifyEmail, '/verify-email/:token', '/verify-email/abc123')
      await screen.findByText(/Email verificado/)

      unmount()
      await vi.advanceTimersByTimeAsync(5000)

      expect(navigate).not.toHaveBeenCalled()
    })
  })

  describe('ResetPassword', () => {
    beforeEach(() => {
      server.use(http.post(`${API}/auth/reset-password`, () =>
        HttpResponse.json({ success: true, message: 'Contraseña actualizada' })))
    })

    // El timer acá se agenda recién al enviar el formulario con éxito, así que
    // el test TIENE que enviarlo: si no, pasa sin probar nada.
    const enviarFormulario = async (user) => {
      await user.type(screen.getByLabelText('Nueva Contraseña'), 'password123')
      await user.type(screen.getByLabelText('Confirmar Contraseña'), 'password123')
      await user.click(screen.getByRole('button', { name: /actualizar|restablecer|cambiar/i }))
      await screen.findByText(/Contraseña actualizada/)
    }

    it('redirige sola cuando la persona se queda', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      renderEnRuta(ResetPassword, '/reset-password/:token', '/reset-password/abc123')

      await enviarFormulario(user)
      await vi.advanceTimersByTimeAsync(2000)

      expect(navigate).toHaveBeenCalledWith('/auth')
    })

    it('[F3-008 corregido] NO redirige si la persona ya se fue', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { unmount } = renderEnRuta(ResetPassword, '/reset-password/:token', '/reset-password/abc123')

      await enviarFormulario(user)
      navigate.mockClear()

      unmount()
      await vi.advanceTimersByTimeAsync(5000)

      expect(navigate).not.toHaveBeenCalled()
    })
  })
})
