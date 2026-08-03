// utils/auth.js
const API_URL = import.meta.env.VITE_API_URL

export const getAuthHeaders = () => {
  const token = localStorage.getItem('token')
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`
  }
}

export const logout = () => {
  localStorage.removeItem('token')
  localStorage.removeItem('user')
  window.location.href = '/auth'
}

// Verificar si el token es válido y no ha expirado
export const isTokenValid = () => {
  const token = localStorage.getItem('token')
  if (!token) return false

  try {
    // Decodificar el payload del JWT (segunda parte)
    const payload = JSON.parse(atob(token.split('.')[1]))
    
    // Verificar si el token ha expirado (exp está en segundos)
    const currentTime = Math.floor(Date.now() / 1000)
    
    if (payload.exp && payload.exp < currentTime) {
      // Token expirado, limpiar storage
      logout()
      return false
    }
    
    return true
  } catch (error) {
    // Token malformado o inválido
    console.error('Error al validar token:', error)
    logout()
    return false
  }
}

export const isAuthenticated = () => {
  return isTokenValid()
}

// Techo de espera para cualquier llamada. Sin esto, un servidor que acepta la
// conexión y nunca responde deja a la persona esperando indefinidamente, sin
// resultado, sin error y sin forma de cortar (F3-007).
export const API_TIMEOUT_MS = 15000

const crearError = (mensaje, nombre) => {
  const error = new Error(mensaje)
  error.name = nombre
  return error
}

// Función centralizada para hacer llamadas a la API con manejo automático de 401
export const apiCall = async (endpoint, options = {}) => {
  // Verificar token antes de hacer la llamada
  if (!isTokenValid()) {
    logout()
    throw new Error('Sesión expirada')
  }

  // `timeoutMs` y `signal` son de este wrapper, no de fetch: se sacan de las
  // opciones para no reenviarlos tal cual.
  const { timeoutMs = API_TIMEOUT_MS, signal: signalDelLlamador, ...fetchOptions } = options

  const defaultHeaders = getAuthHeaders()

  const config = {
    ...fetchOptions,
    headers: {
      ...defaultHeaders,
      ...options.headers
    }
  }

  // Se distinguen tres finales distintos, porque para quien llama NO son lo
  // mismo: el timeout hay que avisarlo, el aborto propio hay que ignorarlo en
  // silencio, y el error HTTP tiene su propio mensaje.
  const controller = new AbortController()
  let porTimeout = false

  const abortarPorElLlamador = () => controller.abort()
  if (signalDelLlamador) {
    if (signalDelLlamador.aborted) abortarPorElLlamador()
    else signalDelLlamador.addEventListener('abort', abortarPorElLlamador, { once: true })
  }

  const timeoutId = setTimeout(() => {
    porTimeout = true
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetch(`${API_URL}${endpoint}`, {
      ...config,
      signal: controller.signal
    })

    // Si es 401, el token es inválido en el servidor
    if (response.status === 401) {
      logout()
      throw new Error('Sesión expirada o inválida')
    }

    // Si no es OK, lanzar error con el mensaje del servidor
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}))
      throw new Error(errorData.error || `Error ${response.status}`)
    }

    return await response.json()
  } catch (error) {
    if (error.message === 'Sesión expirada' || error.message === 'Sesión expirada o inválida') {
      throw error
    }

    if (error.name === 'AbortError') {
      if (porTimeout) {
        throw crearError(
          'La solicitud tardó demasiado y se canceló. Revisá tu conexión y probá de nuevo.',
          'TimeoutError'
        )
      }
      // Cancelación pedida por quien llama: no es una falla que haya que
      // mostrarle a nadie.
      throw crearError('Solicitud cancelada.', 'AbortError')
    }

    // fetch rechaza con TypeError ante un fallo de red, y su mensaje es del
    // navegador: "Failed to fetch". Ese texto termina en el aviso que ve la
    // persona, así que se reemplaza por uno en castellano y accionable.
    if (error instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(error.message)) {
      throw crearError(
        'No se pudo conectar con el servidor. Revisá tu conexión y probá de nuevo.',
        'NetworkError'
      )
    }

    // Si es error de red o el servidor no responde
    throw new Error(error.message || 'Error de conexión con el servidor')
  } finally {
    clearTimeout(timeoutId)
    signalDelLlamador?.removeEventListener('abort', abortarPorElLlamador)
  }
}
