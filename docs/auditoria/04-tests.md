# Fase 4 — Suite de tests

Fecha: **2026-07-31**
Rama: **`auditoria`**

Regla que no se negoció en ningún momento: **si un test falla, se arregla el código o se corrige el test. Nunca se borra, se comenta ni se le pone `.skip`.** Los tres fallos que aparecieron durante la construcción están documentados abajo con su causa y su resolución.

## Resumen

| Suite | Archivos | Tests | Estado |
|---|---:|---:|---|
| Backend (integración + unitarios) | 6 | **130** | ✅ |
| Frontend (unitarios + componentes) | 4 | **98** | ✅ |
| E2E (Playwright) | 2 | **19** | ✅ |
| **Total** | **12** | **247** | ✅ |

## Stack

El repo no tenía ninguna infraestructura de tests, así que se eligió desde cero:

| Herramienta | Dónde | Por qué |
|---|---|---|
| **Vitest** | backend y frontend | El frontend ya usa Vite 7; compartir toolchain evita mantener dos configuraciones de transpilación. En el backend se eligió por coherencia. |
| **Supertest** | backend | Ejerce la app Express real sin abrir un puerto. |
| **mongodb-memory-server** | backend y E2E | MongoDB real y efímero. Los índices únicos y los planes de ejecución se verifican de verdad, no contra un doble. |
| **React Testing Library** | frontend | Prueba lo que ve el usuario, no el estado interno. |
| **MSW** | frontend | Intercepta a nivel de red: el código de la app no se entera de que está bajo test. |
| **Playwright** | E2E | Único navegador real de la suite. |

## Cómo correr todo

```bash
# Backend
cd backend
npm test              # 130 tests
npm run test:coverage
npm run test:watch

# Frontend
cd frontend
npm test              # 98 tests
npm run test:coverage
npm run lint

# E2E (levanta backend + SPA + MongoDB solo)
cd frontend
npx playwright install chromium   # sólo la primera vez
npm run test:e2e
npm run test:e2e:headed
```

No hace falta MongoDB instalado ni archivos `.env`: todo se levanta en memoria.

## Salida real

Ejecutada el 2026-07-31, sin editar.

```
############ BACKEND ############
 RUN  v4.1.10 C:/Users/famas/OneDrive/Escritorio/Administrador/Prompt-Administrador/backend

 Test Files  6 passed (6)
      Tests  130 passed (130)
   Start at  02:17:03
   Duration  36.07s (transform 301ms, setup 3.98s, import 2.80s, tests 27.68s, environment 1ms)

############ FRONTEND ############
 RUN  v4.1.10 C:/Users/famas/OneDrive/Escritorio/Administrador/Prompt-Administrador/frontend

 Test Files  4 passed (4)
      Tests  98 passed (98)
   Start at  02:17:41
   Duration  6.16s (transform 448ms, setup 2.75s, import 970ms, tests 3.05s, environment 7.26s)

############ LINT ############
  92 |   useEffect(() => {  react-hooks/set-state-in-effect

✖ 2 problems (2 errors, 0 warnings)
```

```
############ E2E ############
[19/19] [chromium] › e2e\voz.spec.js:153:3 › Sin soporte de Web Speech › [F1-020 abierto] el botón sigue habilitado aunque no haya soporte

  19 passed (54.5s)
```

Los 2 errores de `eslint` son **previos a la auditoría**: `react-hooks/set-state-in-effect` en `Home.jsx` y `VerifyEmail.jsx`, presentes en `main`. Se verificó explícitamente que la auditoría no agregó ninguno: el commit de F3-002 había introducido un warning y se corrigió en `76f74d5`.

## Estructura

```
backend/
├── vitest.config.js
└── tests/
    ├── setup.js                    # MongoDB en memoria + limpieza entre tests
    ├── helpers.js                  # construcción de app, usuarios, tareas
    ├── unit/
    │   └── logger.test.js          # contrato del logger [F3-001]
    └── integration/
        ├── health.test.js
        ├── auth.test.js            # registro, login, JWT, reset, verificación
        ├── tasks.test.js           # CRUD, validación, tope de listado
        ├── idor.test.js            # autorización a nivel objeto
        └── security.test.js        # inyección NoSQL, headers, fugas

frontend/
├── vitest.config.js
├── playwright.config.js
├── tests/
│   ├── setup.js
│   ├── mocks/server.js             # handlers MSW
│   ├── unit/
│   │   ├── auth.test.js
│   │   ├── useSpeechRecognition.test.jsx
│   │   └── voicePerformance.test.js
│   └── components/Home.test.jsx
└── e2e/
    ├── README.md                   # setup de audio, explicado en detalle
    ├── fixtures/{comando.wav, voice.js}
    ├── voz.spec.js
    └── tareas.spec.js
```

## Cobertura

Se apuntó a caminos críticos, no a un porcentaje.

### Backend — 82,88% sentencias · 80,98% ramas

```
File               | % Stmts | % Branch | % Funcs | % Lines
-------------------|---------|----------|---------|--------
All files          |   82.88 |    80.98 |   81.08 |   83.21
  app.js           |    91.3 |       75 |     100 |    91.3
  email.js         |   65.38 |       50 |      75 |   65.21
  env.js           |   31.81 |    18.75 |       0 |   33.33
  mongo.js         |   66.66 |      100 |      50 |   66.66
  authController   |   84.09 |    91.89 |     100 |   84.09
  taskController   |   91.66 |      100 |     100 |   91.37
  auth.js          |     100 |    83.33 |     100 |     100
  limiter.js       |   83.33 |       60 |   85.71 |   83.33
  logger.js        |   86.66 |    92.85 |   66.66 |   86.66
```

`env.js` queda bajo a propósito: su rama principal termina en `process.exit(1)` y cubrirla exigiría un test de proceso. `index.js` y `https.js` están excluidos por la misma razón — se cubren desde el test de fail-fast de F1-001, que corre en su propio proceso.

### Frontend — 62,55% sentencias

```
File                  | % Stmts | % Branch | % Funcs | % Lines
----------------------|---------|----------|---------|--------
utils/auth.js         |     100 |    95.23 |     100 |     100
hooks/...Recognition  |   97.05 |    93.33 |     100 |   96.96
utils/voicePerf...    |   92.04 |    82.75 |   92.85 |   94.93
pages/Home.jsx        |   87.61 |    81.03 |   94.28 |   87.12
pages/AuthPage.jsx    |       0 |        0 |       0 |       0
pages/Dashboard.jsx   |       0 |        0 |       0 |       0
pages/Tutorial.jsx    |       0 |        0 |       0 |       0
```

**El 62% es honesto y está bien repartido.** El flujo de voz, el cliente HTTP, la instrumentación y la pantalla de tareas —o sea, todo lo que la auditoría tocó o encontró roto— están entre 87% y 100%. Lo que figura en 0% son pantallas secundarias, y `AuthPage` en particular **sí** está ejercida de punta a punta por los E2E, que no cuentan para este número.

Un 90% conseguido testeando `Tutorial.jsx` no habría agregado ni una sola garantía sobre los hallazgos de esta auditoría.

## Regresiones de hallazgos corregidos

Cada Crítico o Alto arreglado tiene un test que **fallaría si el bug volviera**.

| Hallazgo | Sev. | Tests |
|---|---|---|
| **F2-001** — inyección NoSQL en reset | Crítico | 5 operadores (`$ne`, `$gt`, `$regex`, `$exists`, `$nin`), 7 formas inválidas de token, 4 de contraseña, verificación de que la contraseña de la víctima queda intacta, de que la víctima sigue pudiendo entrar, de que **no se consulta la base** con token inválido, y de que el flujo legítimo sigue funcionando |
| **F2-003** — escrituras ilimitadas | Alto | Corta en 429 tras exactamente 60 escrituras; las lecturas no se bloquean; el límite es por usuario y no global |
| **F1-002** — rate limit de `/auth` | Alto | 429 tras exactamente 15 intentos con los valores de producción |
| **F1-003** — borrado masivo parcial | Alto | Ante fallo parcial conserva **sólo** las no borradas y avisa cuántas fallaron |
| **F3-003** — listado sin tope | Alto | Máximo 200 por defecto, el cliente no puede superar 500, `limit` inválido cae al default, `hasMore` correcto, y el frontend muestra el aviso de truncado |
| **F3-001** — logger bloqueante | Alto | Una línea JSON, campos exactos, plantilla de ruta en vez de URL con token, y cero headers/body/credenciales |
| **IDOR** (verificación negativa) | — | Un test por cada ruta con ID: GET, PATCH y DELETE cruzados dan 404; responde 404 y no 403 para no confirmar existencia |

## Tests que documentan hallazgos ABIERTOS

Diez tests llevaban `[F1-0XX abierto]` o `[F3-006 abierto]` en el nombre. **No estaban mal escritos.** Fijaban el comportamiento de hallazgos Medios que se decidió no corregir, para que el día que alguien los arreglara la suite fallara y lo obligara a actualizarlos a conciencia.

Quedan abiertos éstos:

| Test | Hallazgo | Qué fija |
|---|---|---|
| acepta texto de solo espacios | F1-006 | `POST /tasks` con `"   "` devuelve 201 |
| persiste `text=null` | F1-006 | `findOneAndUpdate` sin `runValidators` viola el `required` del schema |
| payload base64url rompe `atob` | F1-023 | El cliente rechaza un token que el servidor considera válido |

Y éstos ya se cerraron: los tests pasaron a afirmar la corrección.

| Test | Hallazgo | Qué afirma ahora |
|---|---|---|
| conserva todos los resultados del evento | F1-016 | Se recorre desde `resultIndex` y no se pierde texto dictado |
| resultado tardío tras desmontar | F3-006 | El cleanup desconecta los handlers y usa `abort()`: no hay tarea fantasma |
| permiso denegado / captura / red | F1-020 | Cada fallo se explica en pantalla y dice qué hacer |
| botón sin soporte | F1-020 | `Home` consume `isSupported` y deshabilita el micrófono |
| POST fallido tras dictar | F1-019 | Se avisa, el texto no se pierde y hay reintento |

La regla no cambia: **si un test falla, se arregla el código o se corrige el test a conciencia.** Nunca se borra ni se le pone `.skip`.

## Los tres fallos que aparecieron, y cómo se resolvieron

Se documentan porque la regla era no esconderlos.

**1. Siete tests de paginación en rojo — fallo del test.**
El `afterEach` global vacía las colecciones entre tests, así que el sembrado de 640 tareas hecho en `beforeAll` sólo sobrevivía al primer test. Se movió a `beforeEach`. El código estaba bien.

**2. Un test de `atob` en rojo — fallo del test.**
El payload elegido no llegaba a producir `+` ni `/` en base64, así que no probaba nada. Se corrigió generando el payload con un relleno que corre el alineamiento de bytes, más una aserción que **verifica que el carácter conflictivo esté presente** antes de seguir. El guard hizo su trabajo: sin él, el test habría pasado en verde sin ejercer el bug.

**3. Doce E2E en rojo — la aplicación funcionando correctamente.**
Cada test E2E registra e inicia sesión: dos requests a `/auth`. Con el límite productivo de 15 por ventana, la suite se autobloqueaba a partir del octavo test. **El rate limiter no falló: hizo exactamente lo que debía.** Se resolvió haciendo los límites configurables por variable de entorno (`AUTH_RATE_LIMIT_MAX`, `TASK_WRITE_RATE_LIMIT_MAX`) con los valores de producción como default, y relajándolos sólo en el servidor E2E. El rate limiting con valores reales se sigue verificando en la suite de integración.

## Cambios en código de producción para testabilidad

Tres, todos sin cambio de comportamiento por defecto:

1. **`src/app.js` nuevo.** Se extrajo la construcción de la app Express. `index.js` sigue siendo el composition root: valida entorno, conecta Mongo y escucha. Permite ejercer la app real con Supertest sin abrir un puerto.
2. **`limiter.js` pasa de singletons a fábricas.** En producción se construye una sola app, así que el comportamiento es idéntico; en tests evita que el contador se filtre entre archivos.
3. **Límites de rate limit configurables por entorno.** Sin las variables, rigen los valores de producción de siempre.

Verificado tras cada cambio: la batería de 16 comprobaciones de la revisión de Fases 0-2 siguió pasando 16/16.

## CI

`.github/workflows/ci.yml`:

| Job | Cuándo | Qué |
|---|---|---|
| `lint` | push y PR | `eslint`, **sin bloquear** por ahora |
| `test-backend` | push y PR | 130 tests, con caché del binario de MongoDB |
| `test-frontend` | push y PR | 98 tests |
| `build` | push y PR | Build de producción |
| `e2e` | **sólo PR** | 19 tests con Chromium; sube el reporte si falla |

Dos decisiones que conviene explicitar:

- **No hay job de typecheck.** El proyecto es JavaScript sin TypeScript ni `checkJs`. Se dejó anotado en el workflow en vez de simular un paso que no existe.
- **El lint no bloquea todavía.** Arrastra 2 errores previos a la auditoría. Convertirlo en gate exige corregirlos primero, y eso cambia comportamiento en `Home.jsx` y `VerifyEmail.jsx` — decisión que excede esta fase.

## Qué NO cubre esta suite

Honestidad sobre los límites:

- **El reconocimiento de voz real.** Chromium headless no lleva el servicio de transcripción de Google, y además la app nunca llama a `getUserMedia`: delega todo en la Web Speech API. Los E2E inyectan un `SpeechRecognition` determinista. Se prueba todo lo que pasa **desde** que hay una transcripción; la calidad del reconocimiento depende del navegador y del proveedor (ver F2-004). Explicado en detalle en `frontend/e2e/README.md`.
- **La latencia real del pipeline de voz.** La instrumentación de F3-002 está aplicada y bajo test, pero medir de verdad exige dictado humano en un navegador con reconocimiento real. **Sigue siendo el número que falta de la Fase 3.**
- ~~**R-001, el `trust proxy = 2`.** Requiere un deploy instrumentado; ningún test local puede cerrarlo.~~ **Cerrado el 2026-08-03.** Se midió con la sonda `proxy_chain_probe` en el deploy real: la cadena tiene 3 saltos. El *valor* sigue sin poder medirse localmente, pero ahora `backend/tests/unit/trustProxy.test.js` fija el número medido, así que un cambio accidental sí falla en CI.
- **Comportamiento multi-instancia** del limiter (F2-005): requiere más de una réplica.
- **Web Vitals y carga percibida** (F3-005): requiere navegador con red controlada.
- **Los proveedores de STT/TTS mockeados con MSW** que pedía el plan original: no existen en el código. El repo no llama a ningún proveedor externo de voz. MSW se usa para mockear el propio backend.
