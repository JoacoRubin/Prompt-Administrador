import { describe, it, expect, beforeEach, vi } from 'vitest'
import { getAuthHeaders, isTokenValid, isAuthenticated, apiCall, logout, API_TIMEOUT_MS, decodeTokenPayload } from '../../src/utils/auth.js'
import { server, db, makeTask, API } from '../mocks/server.js'
import { http, HttpResponse } from 'msw'

/** Arma un JWT de mentira: el cliente sólo decodifica, la autoridad es el servidor. */
const fakeJwt = (payload) => {
  const b64 = (obj) => btoa(JSON.stringify(obj)).replace(/=+$/, '')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.firma-irrelevante`
}

const enUnaHora = () => Math.floor(Date.now() / 1000) + 3600
const haceUnaHora = () => Math.floor(Date.now() / 1000) - 3600

describe('isTokenValid', () => {
  it('devuelve false si no hay token', () => {
    expect(isTokenValid()).toBe(false)
  })

  it('devuelve true con un token vigente', () => {
    localStorage.setItem('token', fakeJwt({ id: '1', exp: enUnaHora() }))
    expect(isTokenValid()).toBe(true)
  })

  it('devuelve false y limpia el storage con un token expirado', () => {
    localStorage.setItem('token', fakeJwt({ id: '1', exp: haceUnaHora() }))
    localStorage.setItem('user', '{"id":"1"}')

    expect(isTokenValid()).toBe(false)
    expect(localStorage.getItem('token')).toBeNull()
    expect(localStorage.getItem('user')).toBeNull()
  })

  it.each([
    ['sin puntos', 'no-es-un-jwt'],
    ['payload no base64', 'a.!!!.c'],
    ['payload no JSON', `a.${btoa('esto no es json')}.c`],
    ['string vacío…', ' ']
  ])('devuelve false con un token malformado: %s', (_label, token) => {
    localStorage.setItem('token', token)
    expect(isTokenValid()).toBe(false)
  })

  it('acepta un token sin exp: no se puede afirmar que expiró', () => {
    localStorage.setItem('token', fakeJwt({ id: '1' }))
    expect(isTokenValid()).toBe(true)
  })

  // F1-023 CORREGIDO. El JWT usa base64url, pero el cliente pasaba el payload
  // directo a `atob`, que sólo entiende base64 clásico. Un payload con '-' o
  // '_' —que aparece según los bytes del username— reventaba, y el cliente
  // rechazaba un token que el servidor consideraba válido.
  it('[F1-023 corregido] acepta un payload base64url que contiene - o _', () => {
    // btoa sólo acepta Latin1, así que primero se pasa el JSON a bytes UTF-8.
    // Es exactamente lo que le falta al cliente para decodificar bien.
    const aBase64 = (obj) =>
      btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(obj))))

    // Que aparezca '+' o '/' depende del alineamiento de los bytes en grupos
    // de tres, así que se corre el offset con un relleno de un byte hasta
    // dar con uno. Acotado y determinista.
    let base64 = ''
    for (let relleno = 0; relleno < 3 && !/[+/]/.test(base64); relleno++) {
      base64 = aBase64({
        id: '1',
        username: `${'x'.repeat(relleno)}¿अ`,
        exp: enUnaHora()
      })
    }

    // Si no hay carácter conflictivo, el test no estaría probando nada.
    expect(base64).toMatch(/[+/]/)

    const base64url = base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(base64url).toMatch(/[-_]/)

    localStorage.setItem('token', `header.${base64url}.firma`)

    // El cliente ya no rechaza un token que el servidor considera válido.
    expect(isTokenValid()).toBe(true)
    expect(localStorage.getItem('token')).not.toBeNull()
  })
})

// El decoder vive aparte porque lo usan dos caminos distintos —`isTokenValid` y
// la pantalla de login— y antes cada uno lo resolvía a mano con `atob`.
describe('decodeTokenPayload [F1-023]', () => {
  const aBase64Url = (obj) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(obj))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  it('decodifica un payload simple', () => {
    const token = `h.${aBase64Url({ id: '1', username: 'ana' })}.f`

    expect(decodeTokenPayload(token)).toEqual({ id: '1', username: 'ana' })
  })

  // btoa/atob trabajan sobre Latin1: sin TextDecoder, un nombre con acentos o
  // emoji se decodifica como bytes sueltos y sale texto roto.
  it.each([
    ['acentos', 'José Ñoño'],
    ['emoji', 'ana 😀'],
    ['no latino', 'अनन्या'],
    ['mezcla', '¿Ana? 😀 Ñ']
  ])('preserva un username con %s', (_label, username) => {
    const token = `h.${aBase64Url({ id: '1', username })}.f`

    expect(decodeTokenPayload(token).username).toBe(username)
  })

  it('resuelve el padding que base64url omite', () => {
    // Un payload cuya longitud en base64 no es múltiplo de 4 sin el relleno.
    const token = `h.${aBase64Url({ a: 1 })}.f`

    expect(decodeTokenPayload(token)).toEqual({ a: 1 })
  })

  it.each([
    ['sin puntos', 'no-es-un-jwt'],
    ['payload vacío', 'h..f'],
    ['payload no base64', 'h.!!!.f'],
    ['payload no JSON', `h.${btoa('esto no es json')}.f`],
    ['string vacío', ''],
    ['no es string', null]
  ])('devuelve null ante un token inválido: %s', (_label, token) => {
    expect(decodeTokenPayload(token)).toBeNull()
  })
})

describe('getAuthHeaders', () => {
  it('incluye el bearer del storage', () => {
    localStorage.setItem('token', 'abc123')
    expect(getAuthHeaders()).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer abc123'
    })
  })
})

describe('isAuthenticated', () => {
  it('refleja la validez del token', () => {
    expect(isAuthenticated()).toBe(false)
    localStorage.setItem('token', fakeJwt({ id: '1', exp: enUnaHora() }))
    expect(isAuthenticated()).toBe(true)
  })
})

describe('logout', () => {
  it('limpia credenciales y redirige a /auth', () => {
    localStorage.setItem('token', 'x')
    localStorage.setItem('user', 'y')

    logout()

    expect(localStorage.getItem('token')).toBeNull()
    expect(localStorage.getItem('user')).toBeNull()
    expect(window.location.href).toBe('/auth')
  })
})

describe('apiCall', () => {
  beforeEach(() => {
    localStorage.setItem('token', fakeJwt({ id: 'user-1', exp: enUnaHora() }))
  })

  it('devuelve el JSON del servidor en el camino feliz', async () => {
    db.seed([makeTask('Comprar pan')])

    const res = await apiCall('/tasks')

    expect(res.success).toBe(true)
    expect(res.data).toHaveLength(1)
    expect(res.data[0].text).toBe('Comprar pan')
  })

  it('adjunta el header Authorization', async () => {
    let recibido
    server.use(http.get(`${API}/tasks`, ({ request }) => {
      recibido = request.headers.get('authorization')
      return HttpResponse.json({ success: true, data: [] })
    }))

    await apiCall('/tasks')

    expect(recibido).toMatch(/^Bearer /)
  })

  it('lanza y desloguea ante un 401 del servidor', async () => {
    server.use(http.get(`${API}/tasks`, () =>
      HttpResponse.json({ success: false }, { status: 401 })))

    await expect(apiCall('/tasks')).rejects.toThrow(/Sesión expirada/)
    expect(localStorage.getItem('token')).toBeNull()
  })

  it('propaga el mensaje de error del servidor', async () => {
    server.use(http.post(`${API}/tasks`, () =>
      HttpResponse.json({ success: false, error: 'Texto inválido' }, { status: 400 })))

    await expect(apiCall('/tasks', { method: 'POST' })).rejects.toThrow('Texto inválido')
  })

  it('degrada a un mensaje genérico si el error no trae JSON', async () => {
    server.use(http.get(`${API}/tasks`, () =>
      new HttpResponse('<html>boom</html>', { status: 500 })))

    await expect(apiCall('/tasks')).rejects.toThrow('Error 500')
  })

  // El mensaje de fetch ante una caída de red es "Failed to fetch": del
  // navegador, en inglés, y sin ninguna acción posible. Como este mensaje se le
  // muestra a la persona en el aviso de tarea no guardada, tiene que ser
  // castellano y accionable.
  it('convierte una caída de red en un mensaje accionable, no en "Failed to fetch"', async () => {
    server.use(http.get(`${API}/tasks`, () => HttpResponse.error()))

    const error = await apiCall('/tasks').catch((e) => e)

    expect(error.message).toMatch(/no se pudo conectar/i)
    expect(error.message).not.toMatch(/failed to fetch/i)
    expect(error.name).toBe('NetworkError')
  })

  it('no llama a la red si el token ya expiró', async () => {
    localStorage.setItem('token', fakeJwt({ id: '1', exp: haceUnaHora() }))
    let llamado = false
    server.use(http.get(`${API}/tasks`, () => {
      llamado = true
      return HttpResponse.json({ success: true, data: [] })
    }))

    await expect(apiCall('/tasks')).rejects.toThrow('Sesión expirada')
    expect(llamado).toBe(false)
  })

  // F3-007 CORREGIDO: antes `fetch` iba sin `signal` ni timeout, así que una
  // request estancada dejaba a la persona esperando para siempre, sin tarea,
  // sin error y sin forma de cortar.
  describe('[F3-007 corregido] timeout y cancelación', () => {
    /** Handler que nunca responde: simula el servidor que se cuelga. */
    const servidorColgado = (metodo = 'get') => {
      server.use(http[metodo](`${API}/tasks`, () => new Promise(() => {})))
    }

    it('corta la request si el servidor no responde a tiempo', async () => {
      servidorColgado()

      await expect(apiCall('/tasks', { timeoutMs: 40 }))
        .rejects.toThrow(/tardó demasiado/i)
    })

    it('el timeout se distingue de cualquier otro error', async () => {
      servidorColgado()

      const error = await apiCall('/tasks', { timeoutMs: 40 }).catch((e) => e)

      expect(error.name).toBe('TimeoutError')
    })

    it('el timeout es configurable por llamada', async () => {
      servidorColgado()

      const empezo = Date.now()
      await apiCall('/tasks', { timeoutMs: 40 }).catch(() => {})
      const tardo = Date.now() - empezo

      // Muy por debajo del default: prueba que el valor recibido se respeta.
      expect(tardo).toBeLessThan(API_TIMEOUT_MS)
    })

    it('tiene un timeout por defecto, no espera para siempre', () => {
      expect(Number.isFinite(API_TIMEOUT_MS)).toBe(true)
      expect(API_TIMEOUT_MS).toBeGreaterThan(0)
    })

    it('una respuesta a tiempo no se ve afectada', async () => {
      db.seed([makeTask('Llega bien')])

      const res = await apiCall('/tasks', { timeoutMs: 5000 })

      expect(res.data[0].text).toBe('Llega bien')
    })

    // Si el timer no se limpia, cada llamada deja uno colgado: es la misma
    // clase de fuga que F3-008, y no tiene sentido introducirla acá.
    it('limpia el timer cuando la respuesta llega a tiempo', async () => {
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
      db.seed([makeTask('Llega bien')])

      await apiCall('/tasks')

      expect(clearSpy).toHaveBeenCalled()
      clearSpy.mockRestore()
    })

    it('respeta el signal de quien llama', async () => {
      servidorColgado()
      const controller = new AbortController()
      setTimeout(() => controller.abort(), 20)

      const error = await apiCall('/tasks', { signal: controller.signal }).catch((e) => e)

      expect(error.name).toBe('AbortError')
    })

    it('un aborto del llamador NO se reporta como timeout', async () => {
      servidorColgado()
      const controller = new AbortController()
      setTimeout(() => controller.abort(), 20)

      const error = await apiCall('/tasks', { signal: controller.signal }).catch((e) => e)

      expect(error.name).not.toBe('TimeoutError')
      expect(error.message).not.toMatch(/tardó demasiado/i)
    })

    it('no sale a la red con un signal ya abortado', async () => {
      let llamado = false
      server.use(http.get(`${API}/tasks`, () => {
        llamado = true
        return HttpResponse.json({ success: true, data: [] })
      }))

      const error = await apiCall('/tasks', { signal: AbortSignal.abort() }).catch((e) => e)

      expect(error.name).toBe('AbortError')
      expect(llamado).toBe(false)
    })

    it('un error HTTP sigue siendo un error HTTP, no un aborto', async () => {
      server.use(http.get(`${API}/tasks`, () =>
        HttpResponse.json({ error: 'Texto inválido' }, { status: 400 })))

      const error = await apiCall('/tasks').catch((e) => e)

      expect(error.name).not.toBe('AbortError')
      expect(error.name).not.toBe('TimeoutError')
      expect(error.message).toBe('Texto inválido')
    })

    it('no manda timeoutMs ni signal como opciones de fetch', async () => {
      let metodo
      server.use(http.post(`${API}/tasks`, ({ request }) => {
        metodo = request.method
        return HttpResponse.json({ ok: true }, { status: 201 })
      }))

      await apiCall('/tasks', { method: 'POST', timeoutMs: 5000 })

      expect(metodo).toBe('POST')
    })
  })
})
