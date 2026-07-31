# Fase 0 — Mapa de reconocimiento

## Alcance y criterio

Este documento describe **lo que está implementado en el repositorio**, no lo que prometen los README. Se inspeccionaron el frontend, el backend, los manifiestos y lockfiles, la configuración de despliegue, los `.gitignore` y la colección Bruno. No se ejecutaron la aplicación, tests, builds, instalaciones ni llamadas externas.

La primera conclusión importante es conceptual: hoy no hay un “parser de comandos de voz” ni un pipeline de audio MERN. Hay un CRUD de tareas que usa la Web Speech API del navegador como **dictado**. Cada resultado final reconocido se normaliza mínimamente y se crea como una tarea.

---

## 1. Árbol de módulos y comunicación

```text
Prompt-Administrador/
├── backend/
│   ├── package.json                  # Express 5, Mongoose, JWT, Nodemailer y seguridad HTTP
│   ├── render.yaml                   # Despliegue del servicio Node en Render
│   └── src/
│       ├── index.js                  # Composition root, middleware, rutas y listener HTTP/HTTPS
│       ├── config/
│       │   ├── env.js                # Carga/validación de variables de entorno
│       │   ├── mongo.js              # Conexión Mongoose y health state
│       │   ├── email.js              # Transporter Nodemailer/Gmail
│       │   └── https.js              # Servidor HTTP/HTTPS con certificados locales opcionales
│       ├── controllers/
│       │   ├── authController.js     # Registro, login, verificación y reset de contraseña
│       │   └── taskController.js     # CRUD de tareas restringido por userId
│       ├── middleware/
│       │   ├── auth.js               # Verificación Bearer JWT
│       │   ├── limiter.js            # Rate limit aplicado a /auth
│       │   ├── logger.js              # Log HTTP diario y alerta por email ante 500
│       │   └── security.js            # Helmet, HPP y sanitización manual
│       ├── models/
│       │   ├── auth.model.js         # User
│       │   └── tasks.model.js        # Task
│       ├── routes/
│       │   ├── authRouter.js
│       │   └── taskRouter.js
│       └── templates/email.js        # HTML de reset y alerta de error
├── frontend/
│   ├── package.json                  # React 19, React Router, Lucide, Vite y ESLint
│   ├── vite.config.js
│   ├── vercel.json                   # Rewrite SPA y algunos headers
│   ├── index.html                    # Shell HTML y Google Fonts
│   └── src/
│       ├── main.jsx                  # Bootstrap de React
│       ├── router/RouterApp.jsx      # Rutas del navegador
│       ├── hooks/useSpeechRecognition.js
│       ├── utils/auth.js             # JWT local, headers y wrapper fetch
│       ├── components/
│       │   ├── auth/ProtectedRoute.jsx
│       │   └── layout/Layout.jsx     # Existe, pero RouterApp no lo monta
│       ├── pages/
│       │   ├── AuthPage.jsx
│       │   ├── Home.jsx              # CRUD de tareas y entrada por voz
│       │   ├── Dashboard.jsx
│       │   ├── Tutorial.jsx
│       │   ├── ForgotPassword.jsx
│       │   ├── ResetPassword.jsx
│       │   └── VerifyEmail.jsx
│       └── index.css
└── prompt-utn/                       # Colección Bruno manual para algunas rutas de tareas
```

### Cómo se hablan cliente y servidor

| Mecanismo | Estado verificado | Evidencia |
|---|---|---|
| REST/JSON sobre HTTP(S) | **Sí** | El frontend usa `fetch` directamente para auth y `apiCall()` para tareas (`frontend/src/pages/AuthPage.jsx:31-45`, `frontend/src/utils/auth.js:49-82`). Express monta `/auth` y `/tasks` (`backend/src/index.js:76-77`). |
| Bearer JWT | **Sí, sólo para `/tasks`** | `apiCall()` agrega `Authorization: Bearer ...` (`frontend/src/utils/auth.js:4-9,57-68`) y `authMiddleware` valida el token (`backend/src/middleware/auth.js:4-29`). |
| WebSocket | **No existe** | No hay dependencia `ws`/Socket.IO ni creación de WebSocket en cliente o servidor. |
| Server-Sent Events | **No existe** | No hay `EventSource`, respuestas `text/event-stream` ni endpoints de streaming. |
| Streaming de audio | **No existe en el código de la aplicación** | No hay `getUserMedia`, `MediaRecorder`, `AudioContext`, blobs de audio ni endpoint de upload/transcripción. |

El texto del README que habla de “sincronización en tiempo real” no se corresponde con WebSocket/SSE: la lista se obtiene una vez al montar `Home` y luego se actualiza localmente después de cada request REST (`frontend/src/pages/Home.jsx:33-44,51-99`).

---

## 2. Flujo de voz real, paso a paso

### Trazado implementado

| Paso | Qué ocurre | Archivo y símbolo |
|---|---|---|
| 1. Acción del usuario | El botón de micrófono de `Home` ejecuta `toggle`. El ícono cambia entre `Mic` y `Square` según `isListening`. | `frontend/src/pages/Home.jsx:28-31,133-140` |
| 2. Inicialización del reconocimiento | `useSpeechRecognition` detecta `window.SpeechRecognition` o `window.webkitSpeechRecognition`, instancia la API, fija `continuous = true` e ignora resultados interinos. | `frontend/src/hooks/useSpeechRecognition.js:4-19` |
| 3. Captura del micrófono | `recognition.start()` delega permiso y captura al navegador. **La aplicación no llama a `navigator.mediaDevices.getUserMedia()` ni recibe un `MediaStream`.** | `frontend/src/hooks/useSpeechRecognition.js:53-62`; ausencia verificada en todo el repo |
| 4. Encoding y transporte de audio | Los controla internamente la implementación de Web Speech del navegador. **No hay codec, buffer, blob, upload ni transporte de audio visible o configurable en este repo.** | Ausencia verificada en frontend y backend |
| 5. STT | El navegador entrega eventos `onresult`. El repo no selecciona un proveedor STT, no envía una API key y no puede demostrar desde el código si el navegador procesa localmente o mediante un servicio remoto. | `frontend/src/hooks/useSpeechRecognition.js:20-30` |
| 6. Normalización | Se toma sólo la alternativa `0` del último resultado; se hace `trim`, se descartan textos vacíos o de menos de dos caracteres, se pasa a minúsculas, se capitaliza la primera letra y se agrega punto final. | `frontend/src/hooks/useSpeechRecognition.js:20-29` |
| 7. Parsing de comando | **No existe.** No se detecta intención, entidad, acción, ambigüedad, homófonos, números ni sinónimos. Todo transcript aceptado se considera literalmente el texto de una tarea nueva. | El callback `onResult` apunta directamente a `addTask`: `frontend/src/pages/Home.jsx:13-31` |
| 8. Transporte del resultado | `addTask()` envía `POST /tasks` con JSON `{ "text": transcript }`. `apiCall()` agrega el JWT de `localStorage`. | `frontend/src/pages/Home.jsx:13-25`; `frontend/src/utils/auth.js:4-9,49-82` |
| 9. Autenticación y ejecución | Express verifica el Bearer JWT, toma `req.user.id`, crea `Task({ text, userId })` y guarda en MongoDB. | `backend/src/index.js:77`; `backend/src/middleware/auth.js:4-29`; `backend/src/controllers/taskController.js:39-53` |
| 10. Respuesta | El backend devuelve el documento guardado con HTTP 201. El cliente lo agrega al estado `tasks` y lo renderiza en la lista. | `backend/src/controllers/taskController.js:47-50`; `frontend/src/pages/Home.jsx:17-22,163-223` |
| 11. Feedback de voz/UI | Hay feedback visual de “escuchando” y la tarea aparece en UI. Ante error de reconocimiento o de red sólo se escribe en consola; no hay mensaje de error visible asociado al flujo de voz. | `frontend/src/hooks/useSpeechRecognition.js:32-39`; `frontend/src/pages/Home.jsx:23-25,133-140` |
| 12. TTS | **No existe.** No hay `speechSynthesis`, proveedor TTS ni audio de respuesta. | Ausencia verificada en todo el repo |

### Límites del flujo actual

- `Home` fija el idioma en `es-AR` (`frontend/src/pages/Home.jsx:28-31`). `Dashboard` guarda `appLanguage` en `localStorage`, pero el hook no lo lee (`frontend/src/pages/Dashboard.jsx:25-29`); por lo tanto, el selector no cambia el reconocimiento.
- `continuous = true` implica que cada resultado final aceptado invoca `addTask`; no hay confirmación ni agrupación en una única orden (`frontend/src/hooks/useSpeechRecognition.js:17-29`).
- `onerror` conserva el objeto completo sólo en `console.error` y apaga el indicador; no traduce causas como `not-allowed`, `no-speech` o `network` a feedback de UI (`frontend/src/hooks/useSpeechRecognition.js:32-35`).
- El cleanup llama `stop()` al reconocimiento actual (`frontend/src/hooks/useSpeechRecognition.js:46-50`). No hay streams o contextos de audio propios que cerrar porque la aplicación nunca los crea.
- MongoDB no guarda audio ni una entidad “transcripción”. Guarda únicamente el texto ya normalizado como `Task.text`.

---

## 3. Modelos de Mongoose, índices y sensibilidad

MongoDB crea además el índice `_id` estándar de cada colección. Los `unique: true` de Mongoose declaran índices únicos; no son validadores de aplicación.

### `User`

Definición: `backend/src/models/auth.model.js:4-46`.

| Campo | Tipo/reglas | Sensibilidad |
|---|---|---|
| `username` | `String`, requerido, único, `trim` | PII/identificador de cuenta potencial |
| `email` | `String`, requerido, único, lowercase, `trim` | **PII** y dato de autenticación |
| `password` | `String`, requerido; el controller guarda hash bcrypt | **Credencial derivada sensible** |
| `resetPasswordToken` | `String`, `null` por defecto | **Secreto de recuperación de cuenta**; se guarda en claro |
| `resetPasswordExpires` | `Date`, `null` por defecto | Metadato de seguridad |
| `isVerified` | `Boolean`, `false` por defecto | Estado de seguridad de cuenta |
| `verificationToken` | `String`, `null` por defecto | **Secreto de verificación**; se guarda en claro |
| `createdAt`, `updatedAt` | Timestamps automáticos | Metadatos de actividad |

Índices declarados:

- único ascendente sobre `username`, derivado de `unique: true` (`backend/src/models/auth.model.js:6-10`);
- único ascendente sobre `email`, derivado de `unique: true` (`backend/src/models/auth.model.js:12-17`);
- `_id` estándar de MongoDB.

No hay índices explícitos/TTL para `resetPasswordExpires`, `resetPasswordToken` o `verificationToken`. Tampoco hay campo de expiración para el token de verificación aunque el email afirma que expira en 24 horas (`backend/src/controllers/authController.js:44-54`).

### `Task`

Definición: `backend/src/models/tasks.model.js:5-17`.

| Campo | Tipo/reglas | Sensibilidad |
|---|---|---|
| `text` | `String`, requerido | Puede contener **PII y datos de negocio**; en el flujo de voz es el resultado final del dictado |
| `userId` | `ObjectId`, requerido, sin `ref` | Identificador de propietario; dato vinculable a una persona |
| `done` | `Boolean`, `false` por defecto | Dato de actividad/productividad |
| `createdAt`, `updatedAt` | Timestamps automáticos | Metadatos de actividad |

Índices declarados:

- ascendente sobre `userId` (`backend/src/models/tasks.model.js:15`);
- `_id` estándar de MongoDB.

No se guarda audio, confianza del STT, alternativas, idioma, proveedor ni transcript original. La consulta de listado filtra por `userId` y ordena por `createdAt: -1` (`backend/src/controllers/taskController.js:8`), pero el schema no declara un índice compuesto `{ userId: 1, createdAt: -1 }`.

---

## 4. Superficie de API

### Middleware global relevante

Orden efectivo en `backend/src/index.js`:

1. Helmet y headers propios (`:29-31`);
2. sanitización manual y HPP (`:38-42`);
3. CORS (`:44-50`);
4. parsers JSON/urlencoded, ambos con límite de 10 KiB (`:52-54`);
5. Morgan con logger propio (`:56`);
6. rutas (`:58-77`);
7. 404 (`:79-88`).

Observación verificable: `mongoSanitization` se monta **antes** de `express.json()` y de que el router haya resuelto sus parámetros. En ese punto el body JSON todavía no fue parseado y los params propios de las rutas aún no están disponibles (`backend/src/index.js:38-54`; `backend/src/middleware/security.js:27-37`). Por eso no corresponde contar esa función como validación efectiva del body de cada endpoint. La tabla distingue sanitización global declarada de validación de contrato.

### Endpoints efectivos

| Método | Ruta | Controller | Auth/autorización | Rate limit | Validación de input verificada |
|---|---|---|---|---|---|
| GET | `/` | handler inline | Pública | No | Sin input. Devuelve 200 si Mongoose está conectado y 503 en otro estado (`backend/src/index.js:58-74`). |
| POST | `/auth/register` | `register` | Pública; sin rol | **Sí:** limiter común de `/auth`, 15 solicitudes/10 min | Sólo presencia/truthiness de `username`, `email`, `password`. No valida tipo, formato, longitud ni complejidad (`authController.js:9-22`). Selecciona campos explícitos; no hay mass assignment. |
| POST | `/auth/login` | `login` | Pública | **Sí** | Sólo presencia/truthiness de `email` y `password`; sin esquema ni formato (`authController.js:85-98`). |
| GET | `/auth/verify-email/:token` | `verifyEmail` | Pública; posesión del token | **Sí** | Comprueba que `token` exista y consulta igualdad exacta. Sin formato, longitud ni vencimiento (`authController.js:208-232`). |
| POST | `/auth/forgot-password` | `forgotPassword` | Pública | **Sí** | Sólo presencia/truthiness de `email`; sin formato/tipo (`authController.js:152-176`). |
| POST | `/auth/reset-password` | `resetPassword` | Pública; posesión del token | **Sí** | Exige `token` y `newPassword`; mínimo de 6 caracteres. No valida tipos explícitamente ni formato del token (`authController.js:247-282`). |
| GET | `/tasks` | `getAllTasks` | Bearer JWT; filtra por `req.user.id` | No | Sin body/query. La pertenencia se aplica en la query (`taskController.js:5-12`). |
| GET | `/tasks/:id` | `getTask` | Bearer JWT; busca `_id` **y** `userId` | No | Valida `ObjectId`; sin esquema externo (`taskController.js:15-36`). |
| POST | `/tasks` | `addNewTask` | Bearer JWT; fuerza `userId` desde el token | No | Sólo truthiness de `text`; no tipo, longitud ni whitespace. Construye campos explícitos (`taskController.js:39-53`). |
| PATCH | `/tasks/:id` | `updateTask` | Bearer JWT; actualiza `_id` **y** `userId` | No | Valida `ObjectId`, presencia de al menos `done`/`text` y tipo booleano de `done`. No valida tipo/contenido/largo de `text`. Whitelist manual de ambos campos (`taskController.js:56-97`). |
| DELETE | `/tasks/:id` | `deleteTask` | Bearer JWT; elimina `_id` **y** `userId` | No | Valida `ObjectId` (`taskController.js:100-121`). |

Fuera de esa tabla, cualquier combinación no encontrada termina en el JSON 404 de `backend/src/index.js:79-88`.

No existe:

- endpoint de logout, refresh token, perfil/roles o administración de usuarios;
- endpoint para borrar todas las tareas: el cliente dispara un `DELETE /tasks/:id` por cada tarea (`frontend/src/pages/Home.jsx:74-84`);
- endpoint de audio, STT, TTS, LLM, WebSocket o SSE;
- rol `admin` o cualquier campo de rol en `User`. La autorización implementada es autenticación JWT más ownership de tareas.

---

## 5. Dependencias e integraciones externas

| Integración | Función | Autenticación/configuración | Dónde se invoca |
|---|---|---|---|
| Web Speech API del navegador | Speech-to-text para dictar el texto de una tarea | Sin credencial de la app. El navegador decide disponibilidad e implementación. El repo fija `es-AR`. | **Cliente**, `frontend/src/hooks/useSpeechRecognition.js` |
| Gmail vía Nodemailer | Verificación de email, recuperación de contraseña y alerta ante HTTP 500 | Variables server-side `EMAIL_USER`, `PASS_GOOGLE_APP`; `ADMIN_EMAIL` para alertas | **Servidor**, `backend/src/config/email.js`, controllers de auth y logger |
| MongoDB/Mongoose | Persistencia de usuarios y tareas | `URI_DB` | **Servidor**, `backend/src/config/mongo.js` |
| Google Fonts | Descarga de Inter y Poppins | Sin autenticación | **Cliente**, `frontend/index.html:9-13` |
| Render | Hosting previsto del backend | `backend/render.yaml`; variables gestionadas por plataforma | Infraestructura, no llamada desde código de negocio |
| Vercel | Hosting previsto del frontend/SPA | `frontend/vercel.json`; `VITE_API_URL` en build/deploy | Infraestructura |

JWT se firma/verifica internamente con `JWT_SECRET`; no es un proveedor externo (`backend/src/controllers/authController.js:126-131`, `backend/src/middleware/auth.js:17-23`).

**No hay proveedor STT explícito**, SDK o API key de voz en el código. Tampoco hay integración TTS o LLM. Por lo tanto, desde este repositorio no se puede atribuir el audio a Google, Microsoft u otro proveedor: esa decisión queda encapsulada en la implementación de `SpeechRecognition` del navegador.

Variables de entorno referenciadas, sin exponer valores: `URI_DB`, `JWT_SECRET`, `PORT`, `FRONTEND_URL`, `EMAIL_USER`, `PASS_GOOGLE_APP`, `ADMIN_EMAIL`, `NODE_ENV`, `USE_HTTPS` y `VITE_API_URL` (`backend/src/config/env.js:10-68`, `frontend/src/utils/auth.js:2`).

---

## 6. Capacidades operativas: qué existe y qué falta

| Capacidad | Estado verificado | Evidencia/alcance |
|---|---|---|
| Tests automatizados | **No existe** | No hay archivos de test, configuración de runner ni scripts `test` en ninguno de los dos `package.json`. La colección Bruno contiene requests manuales, no assertions automatizadas, y una request DELETE no coincide con la ruta efectiva porque omite `/:id` (`prompt-utn/delete task.bru:7-10`). |
| CI | **No existe** | No hay `.github/workflows` ni otra configuración de pipeline en el repo. |
| Linting | **Parcial** | Frontend: ESLint configurado y script `npm run lint` (`frontend/eslint.config.js`, `frontend/package.json:6-10`). Backend: sin ESLint/otro linter y sin script de lint (`backend/package.json:6-9`). |
| Type checking | **No existe como tarea** | El proyecto es JavaScript; hay paquetes `@types/*` en frontend, pero no TypeScript, `tsconfig` ni script `typecheck`. |
| Manejo centralizado de errores | **No existe** | Cada controller hace su propio `try/catch`; no hay middleware Express `(err, req, res, next)`. Sólo existe un handler final de 404. |
| Logging estructurado | **Parcial y casero** | `morgan(logger)` arma objetos con campos HTTP y los persiste como un array JSON diario (`backend/src/middleware/logger.js:20-50`). No hay niveles, correlation/request ID, transporte centralizado ni rotación; además convive con muchos `console.log/error/warn`. |
| Rate limiting | **Parcial** | Existe un limiter de 15 requests cada 10 minutos y se aplica a todo `/auth` (`backend/src/middleware/limiter.js`; `backend/src/index.js:76`). No se aplica a `/tasks`, al health check ni por operación/identidad. |
| Headers de seguridad | **Sí en backend; parcial en frontend** | Backend usa Helmet y headers propios (`backend/src/middleware/security.js:44-106`). Vercel declara `nosniff`, frame deny y X-XSS-Protection (`frontend/vercel.json:8-25`). |
| CORS | **Sí** | Permite localhost, `127.0.0.1` y `FRONTEND_URL`, con credentials y métodos acotados (`backend/src/index.js:44-50`). |
| Validación por esquema | **No existe** | No hay Zod/Joi/express-validator ni DTOs. Hay controles manuales por endpoint y casting/constraints de Mongoose. |
| Sanitización NoSQL | **Declarada, pero su orden no cubre el body JSON** | Middleware manual en `security.js`, montado antes del body parser (`backend/src/index.js:38-54`). `express-mongo-sanitize` y `xss-clean` figuran como dependencias pero no se importan. |
| Métricas/tracing | **No existe** | Sólo se registra tiempo total de respuesta HTTP; no hay instrumentación del flujo de voz/STT/API/DB. |

---

## 7. Las 10 zonas que más preocupan

1. **No hay un sistema de comandos de voz, sólo dictado directo.** El producto llama “administración por voz” a un flujo donde cualquier transcript final crea una tarea. Sin parser, intención, confirmación o desambiguación, no hay forma segura de soportar órdenes más complejas ni de evitar altas accidentales.

2. **El STT es una caja negra controlada por el navegador.** La aplicación no controla captura, encoding, transporte, timeout, retención ni proveedor. Eso impide afirmar qué tercero procesa la voz y dificulta ofrecer garantías de privacidad sobre audio potencialmente sensible.

3. **La validación de entrada es insuficiente y la sanitización global está mal posicionada.** Los bodies se aceptan con checks de presencia/tipo muy parciales, y `mongoSanitization` corre antes de que Express parsee JSON. El riesgo alcanza auth y texto de tareas.

4. **El flujo de identidad contradice su propia promesa.** El registro genera token y email de verificación, pero el login tiene la exigencia de verificación comentada (`backend/src/controllers/authController.js:106-115`). Además, el mensaje dice que el enlace vence en 24 horas y el modelo no guarda ningún vencimiento de verificación.

5. **Los tokens de recuperación/verificación se persisten en claro.** Una lectura de base de datos permitiría usar esos secretos mientras sean aceptados. El reset sí tiene fecha de expiración; la verificación no.

6. **La sesión depende de un JWT en `localStorage` y no hay revocación.** `logout()` sólo borra storage del navegador (`frontend/src/utils/auth.js:12-16`); el backend no ofrece logout, refresh, denylist ni rotación. Un token robado sigue válido hasta vencer.

7. **El flujo de voz falla en silencio para el usuario.** Permiso denegado, red del reconocedor, navegador incompatible y errores del POST terminan únicamente en consola o apagando el ícono. No hay estado de error, reintento, confirmación ni cola visible.

8. **No hay tests ni CI y el backend ni siquiera tiene lint.** Auth, ownership, recuperación de contraseña y dictado dependen completamente de verificación manual. La colección Bruno no cubre auth ni assertions y contiene al menos una ruta DELETE desactualizada.

9. **El logger hace I/O sincrónico y reescribe todo el archivo en cada request.** `readFileSync` + parse + append + `writeFileSync` sobre un array que crece bloquea el event loop (`backend/src/middleware/logger.js:35-50`). Tampoco existe un manejo central de errores ni request IDs para investigar fallas distribuidas.

10. **Hay funcionalidad expuesta o documentada que no está conectada.** `/dashboard` no está protegido en `RouterApp` aunque el README lo presenta como protegido (`frontend/src/router/RouterApp.jsx:21-28`); su selector de idioma no afecta a `Home`; “sincronización en tiempo real”, historial y TTS no existen. Esta divergencia entre UI/documentación y comportamiento aumenta errores de producto y falsas garantías.

---

## Inventario de evidencia revisada

Se inventariaron los 50 archivos versionados listados por Git, con lectura detallada de todo el código JavaScript/JSX del backend y de los módulos funcionales del frontend, además de manifiestos, lockfiles, README, configuraciones de despliegue, `.gitignore` y colección Bruno. `frontend/src/index.css` y `frontend/public/vite.svg` se consideraron sólo como assets de presentación; no participan del flujo de datos ni de voz.

No se modificó código fuente ni configuración durante esta fase.

