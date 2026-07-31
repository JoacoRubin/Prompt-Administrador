# Cuerpo del Pull Request

**Título:**

```
chore(audit): auditoría técnica completa — 1 crítico y 7 altos corregidos
```

**Body (pegar tal cual):**

---

Auditoría técnica completa de la aplicación, en seis fases: reconocimiento, correctitud, seguridad, leaks y latencia, suite de tests y verificación final.

**Este PR modifica comportamiento de producción.** No es solo documentación. Ver la sección de cambios de contrato antes de mergear.

## Resumen

- Corrige **1 hallazgo Crítico** (toma de cuenta anónima por inyección NoSQL) y **7 Altos**.
- Agrega una **suite de 257 tests** donde no había ninguno, más CI en GitHub Actions.
- Documenta **50 hallazgos** en total, con los Medios y Bajos registrados sin corregir y con tests que fijan su comportamiento actual.

## Verificación

Salida real, sin editar:

```
BACKEND    140 passed (9 archivos)    72.75s
FRONTEND    98 passed (4 archivos)     6.32s
E2E         19 passed                 51.7s
LINT       ✖ 2 problems (2 errors, 0 warnings)
BUILD      ✓ built in 3.68s
```

Los 2 errores de `eslint` son **previos a esta rama** y están presentes en `main` (`react-hooks/set-state-in-effect` en `Home.jsx` y `VerifyEmail.jsx`). Se verificó que esta rama no agrega ninguno.

## Corregido

### Crítico

| ID | Qué era |
|---|---|
| **F2-001** | Toma de cuenta anónima. El sanitizador se montaba antes de `express.json`, así que nunca veía el body. `{"token":{"$ne":null}}` en `/auth/reset-password` cambiaba la contraseña de una cuenta ajena con reset vigente. |

### Altos

| ID | Qué era |
|---|---|
| **F1-001** | El servidor abría el puerto antes de conectar a Mongo y quedaba vivo sin base, sin reintentar. |
| **F1-002** | `trust proxy` en `false` detrás de Render: el limiter de `/auth` usaba la IP del proxy como clave única. **Ver R-001 abajo.** |
| **F1-003** | El borrado masivo usaba `Promise.all` y ante fallo parcial dejaba visibles tareas ya borradas. |
| **F2-002** | `express-rate-limit@8.2.1`, afectado por GHSA-46wh-pxpv-q5gq. |
| **F2-003** | Sin límite de escritura de tareas: cualquier usuario podía crecer la base sin techo. |
| **F3-001** | Logger HTTP síncrono, escribía a disco sin retención y volcaba URL con tokens, IP y User-Agent. |
| **F3-003** | `GET /tasks` devolvía la colección entera: **47,34 MB** y **4.384 ms** de proceso ocupado a 250.000 tareas. |

### Medios corregidos en el camino

`F1-015` (borrado masivo pisaba tareas nuevas), `F3-004` (faltaba el índice compuesto), `F2-011`/`F2-012` parcial (escapado HTML en mails de alerta, y se quitaron IP y User-Agent).

## Cambios de contrato — leer antes de mergear

1. **`GET /tasks` ya no devuelve todas las tareas.** Ahora aplica un tope de servidor no negociable: 200 por defecto, 500 máximo, y agrega `pageInfo: { limit, hasMore }`. El frontend de este mismo repo se actualiza en el mismo PR y muestra un aviso cuando la lista viene truncada. **No hay forma de alcanzar las tareas anteriores al tope**: la paginación por cursor queda como feature pendiente.

2. **El backend ya no arranca sin base de datos.** Antes abría el puerto igual y respondía 503. Ahora falla rápido con código de salida 1 y deja que la plataforma reinicie. En Render implica ~31 s entre el fallo y la salida (es el `serverSelectionTimeoutMS` por defecto de Mongoose).

3. **Se requiere crear el índice `{ userId: 1, createdAt: -1 }` en Atlas.** Mongoose lo intenta al arrancar vía `autoIndex`, pero sobre la colección existente conviene crearlo explícitamente y en segundo plano **antes** de desplegar.

## Riesgo abierto que exige decisión

### R-001 — `trust proxy = 2` fijado sin medir · Alto

El plan de corrección de F1-002 decía, textual: *"Paso previo obligatorio: medir en el despliegue real la cadena de proxies. No se puede fijar responsablemente `N` sólo leyendo `render.yaml`."*

El fix aplicó igual un valor fijo con un comentario que afirma dos saltos. **Ese número nunca se midió.**

`trust proxy` decide qué entrada de `X-Forwarded-For` se convierte en `req.ip`, que es la clave del limiter de `/auth`. Si la cadena real tiene **más** de 2 hops, `req.ip` pasa a leer una posición que el cliente controla y el rate limit de login se vuelve **evadible** — peor que el bug original. Si tiene **menos**, sigue el bucket compartido que F1-002 quería eliminar.

No se puede cerrar desde el repo: requiere un deploy instrumentado que registre `req.ips`. **Mientras tanto, volver a `trust proxy` false es la posición segura.**

## Tests

| Suite | Archivos | Tests |
|---|---:|---:|
| Backend (integración + unitarios) | 9 | 140 |
| Frontend (unitarios + componentes) | 4 | 98 |
| E2E (Playwright) | 2 | 19 |

Stack: Vitest, Supertest, mongodb-memory-server, React Testing Library, MSW y Playwright. No requiere MongoDB instalado ni archivos `.env`.

- **Un test de IDOR por cada ruta con ID.** GET, PATCH y DELETE cruzados dan 404 — y hay un test que verifica que responde 404 y **no** 403, para no confirmar la existencia del recurso.
- **Cada Crítico y Alto corregido tiene un test que fallaría si el bug volviera.**
- **Diez tests marcados `[F1-0XX abierto]`** fijan el comportamiento actual de hallazgos Medios no corregidos. Si alguien los arregla, esos tests fallan **a propósito**, para que el cambio no pase inadvertido.

Cobertura: backend 82,88% sentencias. Frontend 62,55%, concentrada donde importa — `auth.js` 100%, hook de voz 97%, `voicePerformance` 92%, `Home.jsx` 87,6%.

## Refactor de testabilidad

Tres cambios, ninguno altera comportamiento por defecto:

1. **`backend/src/app.js` nuevo.** Se extrajo la construcción de la app Express; `index.js` sigue siendo el composition root.
2. **`limiter.js` pasa de singletons a fábricas.** En producción se construye una sola app, así que es idéntico.
3. **Límites de rate limit configurables por entorno** (`AUTH_RATE_LIMIT_MAX`, `TASK_WRITE_RATE_LIMIT_MAX`), con los valores de producción como default.

## Lo que NO se pudo verificar

- **La latencia real del pipeline de voz.** La instrumentación (F3-002) está aplicada y bajo test, pero **no produjo un solo número**: la Web Speech API no se ejerce desde Node y Chromium headless no lleva el servicio de transcripción. Requiere dictado humano en un navegador real.
- **R-001**, que necesita deploy instrumentado.
- **El comportamiento en producción de los fixes.** Todo se verificó en local contra MongoDB en memoria; nada contra Atlas, Render ni Vercel.
- La calidad del reconocimiento de voz: los E2E inyectan un `SpeechRecognition` determinista y prueban todo lo que ocurre **desde** que hay una transcripción.

## Próximos pasos recomendados

1. Medir la cadena de proxies de Render y cerrar R-001.
2. Definir cuota de tareas por usuario: F2-003 acotó la velocidad, no el total acumulado.
3. Resolver F2-004 (gobernanza del proveedor de voz), el otro Alto abierto.
4. Cerrar F3-006 y F3-007 (lifecycle del flujo de voz).
5. Convertir el lint en gate y agregar el error middleware JSON.

## Documentos

| Archivo | Contenido |
|---|---|
| `docs/auditoria/RESUMEN.md` | Cierre: arreglado, pendiente, riesgos residuales |
| `docs/auditoria/00-mapa.md` | Reconocimiento del sistema |
| `docs/auditoria/00b-verificacion-fases-0-2.md` | Revisión ejecutada, origen de R-001 |
| `docs/auditoria/01-bugs.md` | 25 hallazgos de correctitud |
| `docs/auditoria/02-seguridad.md` | 17 hallazgos de seguridad |
| `docs/auditoria/03-performance.md` | 8 hallazgos, con mediciones antes y después |
| `docs/auditoria/04-tests.md` | Suite, cobertura y CI |
