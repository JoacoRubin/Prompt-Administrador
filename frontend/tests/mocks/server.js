import { setupServer } from 'msw/node'
import { http, HttpResponse } from 'msw'

export const API = 'http://api.test.invalid'

/** Estado en memoria que imita la persistencia del backend para los tests de UI. */
export const db = {
  tasks: [],
  reset () { this.tasks = [] },
  seed (tasks) { this.tasks = [...tasks] }
}

let nextId = 1
export const makeTask = (text, overrides = {}) => ({
  _id: `task-${nextId++}`,
  text,
  done: false,
  userId: 'user-1',
  createdAt: new Date().toISOString(),
  ...overrides
})

/** JWT con forma real: la app decodifica el payload y compara `exp` antes de guardarlo. */
const b64 = (obj) => btoa(JSON.stringify(obj)).replace(/=+$/, '')
export const makeToken = (payload = {}) => `${b64({ alg: 'HS256' })}.${b64({
  id: 'user-1',
  exp: Math.floor(Date.now() / 1000) + 3600,
  ...payload
})}.firma`

export const handlers = [
  http.post(`${API}/auth/guest`, () => HttpResponse.json({
    success: true,
    message: 'Sesión de invitado creada',
    token: makeToken({ id: 'guest-1', isGuest: true }),
    user: { id: 'guest-1', username: 'invitado-abc12345', isGuest: true }
  }, { status: 201 })),


  http.get(`${API}/tasks`, () => HttpResponse.json({
    success: true,
    data: db.tasks,
    pageInfo: { limit: 200, hasMore: false }
  })),

  http.post(`${API}/tasks`, async ({ request }) => {
    const { text } = await request.json()
    const task = makeTask(text)
    db.tasks.push(task)
    return HttpResponse.json(task, { status: 201 })
  }),

  http.patch(`${API}/tasks/:id`, async ({ request, params }) => {
    const patch = await request.json()
    const task = db.tasks.find((t) => t._id === params.id)
    if (!task) {
      return HttpResponse.json({ success: false, error: 'Tarea no encontrada' }, { status: 404 })
    }
    Object.assign(task, patch)
    return HttpResponse.json(task)
  }),

  http.delete(`${API}/tasks/:id`, ({ params }) => {
    const index = db.tasks.findIndex((t) => t._id === params.id)
    if (index === -1) {
      return HttpResponse.json({ success: false, error: 'Tarea no encontrada' }, { status: 404 })
    }
    const [removed] = db.tasks.splice(index, 1)
    return HttpResponse.json({ success: true, data: { id: removed._id } })
  })
]

export const server = setupServer(...handlers)
