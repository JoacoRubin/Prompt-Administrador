# 🎯 JrubinsteinApp — Administrador de Tareas por Voz

Aplicación full-stack MERN para gestionar tareas dictándolas o escribiéndolas, con autenticación JWT, verificación de email y sesión de invitado.

**[▶️ Probar la app](https://prompt-administrador.vercel.app)** — hay un botón **"Probar sin cuenta"**: no hace falta registrarse ni dar un email. La sesión de invitado es aislada y se borra sola.

| | |
|---|---|
| **Frontend** | https://prompt-administrador.vercel.app *(Vercel)* |
| **API** | https://prompt-administrador-1.onrender.com *(Render)* |
| **Tests** | 190 backend · 171 frontend · 23 E2E = **384** |
| **CI** | Lint, tests de backend y frontend, build, y E2E en cada PR |

> ⚠️ La API está en el plan gratuito de Render: si estuvo inactiva, la primera petición puede tardar ~30 s en despertar el servicio.

---

## Qué tiene de distinto este proyecto

Es un CRUD con voz, sí. Lo que le agrega valor es **cómo se trabajó sobre él después de que funcionaba**: una auditoría técnica documentada, una suite de tests que fija incluso los bugs que se decidió no corregir, y al menos una hipótesis que se midió en producción y resultó estar equivocada.

### El caso R-001: medir en vez de deducir

El rate limiter de `/auth` usa `req.ip` como clave. Detrás de un proxy, qué valor toma `req.ip` depende de `trust proxy`, y ese número estaba fijado en **2** con este comentario:

```js
// Cloudflare y el load balancer de Render agregan dos saltos de proxy.
server.set("trust proxy", 2)
```

**Ese 2 nunca se midió: se dedujo.** La auditoría lo marcó como riesgo abierto y advirtió que, si la cadena real tenía más saltos, el límite de login sería *evadible*.

Para cerrarlo se escribió una sonda —`backend/src/middleware/proxyChain.js`— que se enciende con una variable de entorno, **no registra ninguna dirección IP** (para contar saltos no hacen falta) y se apaga sola después de 20 muestras. Desplegada contra producción devolvió siete muestras consecutivas idénticas:

```json
{"event":"proxy_chain_probe","forwardedCount":3,"trustProxy":2,
 "ipsLength":2,"resolvedFromRight":1}
```

**La cadena tenía 3 saltos, no 2. Y el riesgo era el opuesto al que se temía:**

- **No era evadible.** Un `X-Forwarded-For` inyectado por el cliente quedaba a la izquierda de lo que Express llegaba a leer.
- **Pero el límite era global.** Express resolvía la dirección de un proxy intermedio, **la misma para todos los usuarios**: los 15 intentos por ventana se compartían entre toda la aplicación. Un solo abusador dejaba a los demás sin poder iniciar sesión.

O sea que el hallazgo original que decía haber corregido esto —pasar el limiter de una clave global a una por cliente— **nunca se había corregido de verdad**. Se ajustó a `trust proxy = 3`, se verificó en producción que `resolvedFromRight` pasara de `1` a `2`, y se agregó un test que fija el número exacto, porque la causa de que el error sobreviviera dos semanas fue justamente que **ningún test lo cubría**.

📄 El detalle completo está en [`docs/auditoria/RESUMEN.md`](docs/auditoria/RESUMEN.md).

---

## 🧪 Tests

```bash
cd backend  && npm test              # 190 · Vitest + Supertest + mongodb-memory-server
cd frontend && npm test              # 171 · Vitest + Testing Library + MSW
cd frontend && npx playwright test   # 23  · E2E contra backend y SPA reales
```

Dos decisiones que vale la pena explicar:

**Los tests de integración corren contra una MongoDB real en memoria**, no contra mocks del driver. Un mock del ODM valida que llamaste bien a Mongoose; no valida que el índice exista, que el `required` del schema se aplique, ni que `findOneAndUpdate` respete los validadores — que es exactamente donde estaban los bugs.

**Hay tests que fijan bugs a propósito.** Los hallazgos Medios que se decidió no corregir llevan `[F1-0XX abierto]` en el nombre y afirman el comportamiento *roto*. Si alguien los arregla, la suite falla y lo obliga a actualizar el test a conciencia, en vez de que la corrección pase inadvertida. Cuando se corrigen, pasan a decir `corregido`. La regla es que **un test que falla se arregla o se actualiza, nunca se borra ni se le pone `.skip`**.

El reconocimiento de voz se prueba con un `SpeechRecognition` determinista inyectado antes de que cargue la app: Chromium headless no trae el servicio de transcripción. Se cubre todo lo que pasa **desde** que hay una transcripción. La explicación está en [`frontend/e2e/README.md`](frontend/e2e/README.md).

---

## 📋 Auditoría técnica

En [`docs/auditoria/`](docs/auditoria/) está el trabajo de revisión completo: bugs, seguridad, performance con mediciones antes y después, y estrategia de tests.

Lo que sigue **abierto** también está documentado, con el motivo: hallazgos que dependen de una decisión de producto o legal (gobernanza del proveedor de voz), de acceso a producción, o de una migración de datos. La lista de pendientes es parte del entregable, no una omisión.

---

## 🚀 Stack

**Frontend** — React 19 · Vite 7 · React Router 7 · Web Speech API · CSS vanilla
**Backend** — Node 20 · Express 5 · MongoDB + Mongoose 9 · JWT · bcryptjs · Helmet · express-rate-limit · Nodemailer
**Infra** — MongoDB Atlas · Render · Vercel · GitHub Actions

---

## 📚 Funcionalidades

### Gestión de tareas
- Crear por voz o texto, editar inline, completar, eliminar
- **Un dictado crea una sola tarea**, aunque el navegador lo parta en varios segmentos
- Si el alta falla, se avisa con el texto intacto y un botón de reintento
- Aviso cuando el servidor truncó el listado, para no hacer creer que esas son todas

### Reconocimiento de voz
- Errores explicados en pantalla: permiso denegado, micrófono ausente, sin conexión
- Si el navegador no soporta Web Speech, el botón se deshabilita y se dice por qué
- Idioma configurable en el hook

### Autenticación
- Registro con verificación por email, login con JWT de 1 hora, recuperación de contraseña
- **Sesión de invitado** (`POST /auth/guest`): sin registro, aislada por persona, con vencimiento automático vía TTL de MongoDB — y las tareas heredan ese vencimiento, porque el TTL no cascadea solo

> **Nota honesta:** el bloqueo de login para cuentas sin verificar está implementado pero **comentado** en `authController.js`. Activarlo sin migrar antes las cuentas históricas dejaría afuera a los usuarios existentes. Está registrado como hallazgo abierto (F1-011), no es un descuido.

### Seguridad
- bcrypt para contraseñas, Helmet para headers, sanitización anti-NoSQL injection
- Rate limiting por cliente: **15 intentos/10 min** en `/auth`, **10/hora** para crear invitados, **60/min** para escribir tareas
- Timeout y cancelación en todas las llamadas del cliente

---

## 🏗️ Estructura

```
├── .github/workflows/ci.yml     # Lint (bloqueante), tests, build, E2E en PRs
├── docs/auditoria/              # Bugs, seguridad, performance, tests, resumen
├── backend/
│   ├── src/
│   │   ├── config/              # DB, email, entorno
│   │   ├── controllers/
│   │   ├── middleware/          # auth, security, limiter, logger,
│   │   │                        # errorContract, proxyChain
│   │   ├── models/
│   │   ├── routes/
│   │   ├── templates/           # Emails HTML
│   │   ├── app.js               # Construcción de Express, sin abrir puerto
│   │   └── index.js             # Composition root: valida entorno y conecta
│   ├── scripts/                 # Migración de índices de Atlas
│   └── tests/                   # unit/ e integration/
└── frontend/
    ├── src/
    │   ├── components/          # auth/ (ProtectedRoute), layout/
    │   ├── hooks/               # useSpeechRecognition
    │   ├── pages/               # Cargadas con React.lazy salvo AuthPage
    │   ├── router/
    │   └── utils/               # auth (JWT, apiCall), voicePerformance
    ├── e2e/                     # Playwright + stub de SpeechRecognition
    └── tests/                   # unit/ y components/
```

`app.js` e `index.js` están separados a propósito: permite ejercer la aplicación Express real desde los tests sin abrir un puerto ni conectar a una base externa.

---

## 🔧 Correr en local

**Requiere Node ≥ 20.19** — lo exige Mongoose 9, y `process.loadEnvFile()` existe desde Node 20.12.

```bash
# Backend
cd backend && npm install
# backend/.env
#   URI_DB=mongodb+srv://usuario:password@cluster.mongodb.net/dbname
#   JWT_SECRET=minimo_32_caracteres
#   PORT=1111
#   FRONTEND_URL=http://localhost:5173
#   EMAIL_USER=tu_correo@gmail.com
#   PASS_GOOGLE_APP=contraseña_de_aplicacion
#   ADMIN_EMAIL=tu_correo@gmail.com
npm run dev

# Frontend
cd ../frontend && npm install
# frontend/.env
#   VITE_API_URL=http://localhost:1111
npm run dev
```

El servidor **no abre el puerto si no logra conectar a MongoDB**: falla al arrancar en vez de quedar vivo respondiendo errores.

Los tests no necesitan `.env` ni una base externa: levantan `mongodb-memory-server`.

---

## 🤖 Uso de IA en el desarrollo

Este proyecto es de la materia **Prompt Engineering (UTN)**, así que el uso de IA es parte del entregable.

### Generación inicial
Se usó IA generativa para el andamiaje: componentes de React, el sistema de autenticación JWT completo (controllers, middlewares, rutas, modelos), el hook `useSpeechRecognition`, el middleware de seguridad, los templates de email y la paleta de colores. Acortó de horas a minutos la parte mecánica.

### Auditoría y corrección — donde estuvo el valor real
La segunda etapa fue distinta y más interesante: usar IA como **par técnico para revisar el código ya escrito**. De ahí salieron la suite de 384 tests, la documentación de `docs/auditoria/`, y correcciones concretas.

Lo que se aprendió en el proceso:

- **La IA acepta lo que le decís.** Buena parte del trabajo fue exigir que verificara antes de afirmar. El `trust proxy = 2` es el ejemplo perfecto: sonaba razonable, estaba justificado con un comentario convincente, y estaba mal. **Sólo medirlo lo demostró.**
- **Los tests en verde no son garantía.** Dos defectos de interfaz —un mensaje de error del navegador en inglés a la vista del usuario, y un botón rojo sobre rojo ilegible por especificidad de CSS— aparecieron recién al capturar la pantalla. La suite entera pasaba: afirmaba el DOM correcto mientras el render estaba mal.
- **Generar código es la parte fácil.** Decidir qué medir, qué no corregir todavía, y cómo dejar registrado el motivo, no se delega.

---

## 👨‍💻 Autor

**Joaquín Lautaro Rubinstein** — UTN FRBA
📧 jrubinstein@frba.utn.edu.ar

Proyecto desarrollado con fines educativos para la materia de Prompt Engineering, UTN, 2026.
