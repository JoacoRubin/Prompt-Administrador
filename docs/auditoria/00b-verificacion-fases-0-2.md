# Revisión ejecutada de las Fases 0, 1 y 2

Fecha: **2026-07-31**
Rama: **`auditoria`**
Commit base revisado: **`a258825`**

## Por qué existe este documento

Las Fases 0 a 2 se produjeron bajo una restricción explícita de **no ejecución**: sin `npm install`, sin levantar el servidor, sin base de datos, sin navegador. Por eso `01-bugs.md` marca cada reproducción como *"procedimiento reproducible propuesto, no ejecutado"* y `02-seguridad.md` marca los `curl` ofensivos como **NO EJECUTADO**.

Esa restricción se levantó. Este documento registra el resultado de **ejecutar realmente** esos procedimientos contra el código de la rama, y de contrastar cada fix aplicado con su hallazgo original.

**Conclusión corta:** las 16 predicciones verificables se cumplieron, más el fail-fast de arranque. Los cinco fixes Críticos/Altos aplicados funcionan. Aparece **un problema de integridad de la auditoría en F1-002**, detallado abajo.

## Entorno de verificación

| Elemento | Valor |
|---|---|
| Node | v20.19.5 |
| Base de datos | `mongodb-memory-server` 11.2.0 (instalado como devDependency) |
| Backend | Código real de la rama, arrancado vía `src/index.js` sin modificaciones |
| Puerto | 4599 (verificación funcional) / 4601 (fail-fast) |
| Email | Sin credenciales: el transporter queda deshabilitado y `sendEmail` rechaza. No afecta las rutas verificadas. |

No se atacó producción. Todo corrió contra una instancia local efímera con cuentas descartables.

## Resultado: 16/16 verificaciones funcionales

### F2-001 — NoSQL injection en reset (Crítico) — **CORREGIDO Y VERIFICADO**

Se creó una víctima con token de reset vigente y se ejecutó el ataque documentado.

| Caso | Esperado | Obtenido | |
|---|---|---|---|
| `{"token":{"$ne":null}}` | 400 | `400 {"success":false,"error":"La solicitud contiene campos inválidos"}` | PASS |
| Contraseña de la víctima tras el ataque | intacta | `bcrypt.compare("PasswordOriginal123") === true` | PASS |
| `{"token":{"$regex":"^a"}}` | 400 | `400 campos inválidos` | PASS |
| `{"token":12345}` | 400 | `400 Token o nueva contraseña inválidos` | PASS |
| Token hex64 legítimo | 200 | `200 Contraseña actualizada correctamente` | PASS |

Las dos capas de defensa funcionan y son independientes: el operador Mongo lo frena `mongoSanitization` (ahora montado **después** de `express.json()`, `index.js:56`), y el tipo inválido lo frena el contrato estricto de `resetPassword`. **El flujo legítimo no se rompió**, que era el riesgo del fix.

### F2-003 — Escrituras ilimitadas de tareas (Alto) — **MITIGADO Y VERIFICADO**

70 `POST /tasks` consecutivos con el mismo usuario autenticado:

```
201=60  429=10  primer 429 en el índice 60
```

Exactamente la ventana declarada (60/minuto). Además se confirmó que **`GET /tasks` no queda bloqueado** por el limiter de escritura (200 durante el bloqueo), que era el riesgo de montar el limiter sobre toda la ruta.

Sigue pendiente lo que el hallazgo dejó fuera de alcance: **no hay cuota de almacenamiento ni límite de longitud de `text`**. El rate limit acota la velocidad, no el total acumulado.

### F2-002 — DoS de `express-rate-limit` (Alto) — **PARCHEADO Y VERIFICADO**

```
npm ls express-rate-limit → express-rate-limit@8.2.2
package-lock.json         → 8.2.2
```

Fuera del rango afectado `>=8.2.0 <8.2.2`.

### F1-003 — Borrado masivo parcial (Alto) — **CORREGIDO** (verificado por lectura)

`Home.jsx` usa `Promise.allSettled`, arma un `Set` sólo con los IDs cumplidos y filtra por ese conjunto. Además informa los fallidos. De paso elimina el `setTasks([])` incondicional, que era la causa de **F1-015**.

Verificado estáticamente: la verificación en runtime requiere navegador y queda para los E2E de Fase 4.

### F1-001 — Arranque sin base de datos (Alto) — **CORREGIDO Y VERIFICADO**

Proceso lanzado con `URI_DB` apuntando a un puerto inalcanzable, sondeando el puerto cada segundo:

```
Puerto 4601 llegó a abrirse : false
Código de salida            : 1
Se colgó (>60s sin salir)   : false
Tiempo hasta salir          : 30.8s
```

El listener **nunca** se abre y el proceso termina con código 1. Se descartó además una hipótesis propia: `process.exitCode = 1` no fuerza la salida, así que existía el riesgo de que Mongoose retuviera handles y dejara un proceso zombi. **No ocurre**: el event loop drena limpio.

**Observación operativa:** esos 30.8s son el `serverSelectionTimeoutMS` por defecto de Mongoose. En Render implica ~31 segundos entre el fallo y el reinicio del proceso. No es un bug, pero conviene que sea una decisión explícita y no un default heredado.

### Aislamiento entre usuarios (IDOR) — **SIN HALLAZGOS, AHORA VERIFICADO**

La Fase 2 afirmaba por lectura que no había IDOR. Ahora está ejercido con dos usuarios reales:

| Caso | Obtenido | |
|---|---|---|
| B lee tarea de A | 404 | PASS |
| B modifica tarea de A | 404 | PASS |
| B borra tarea de A | 404 | PASS |
| `GET /tasks` sin token | 401 | PASS |
| `GET /tasks` con token manipulado | 401 | PASS |

Las tres rutas con `:id` aplican ownership dentro de la misma query (`{ _id: id, userId: req.user.id }`), y devuelven 404 en vez de 403 — lo cual además evita confirmar la existencia del recurso ajeno.

### Hallazgos Medios: confirmados vigentes, no corregidos

Se ejecutaron para comprobar que la documentación describe el comportamiento real, no una hipótesis:

| ID | Predicción del hallazgo | Comportamiento real | |
|---|---|---|---|
| F1-006a | `POST /tasks` con `"   "` se acepta | `201` | Confirmado |
| F1-006b | `PATCH` con `text:null` persiste pese a `required:true` | `200`, `text=null` | Confirmado |
| F1-004 | Body ausente devuelve 500 en vez de 400/415 | `500 Error interno del servidor` | Confirmado |
| F1-005 | JSON malformado devuelve HTML, no JSON | `400` con `<!DOCTYPE html>` | Confirmado |

F1-006b es el más incómodo de los cuatro: `findOneAndUpdate` sin `runValidators` deja persistir un `text` nulo que **contradice el propio schema**. El documento lo clasificó Medio y sigue siendo defendible, pero es corrupción silenciosa de datos.

### F2-017 — Dependencias declaradas sin uso — **CONFIRMADO**

`backend/package.json` declara `express-mongo-sanitize` y `xss-clean`; ninguno se importa en `src/`. `npm install` emitió el aviso de deprecación de `xss-clean@0.1.4`.

## Hallazgo nuevo de esta revisión

### R-001 — F1-002 se corrigió violando su propia precondición · **Alto**

El plan de corrección de `01-bugs.md` es inequívoco:

> **Paso previo obligatorio:** medir en el despliegue real la cadena de proxies y comprobar qué header confiable entrega Render. **No se puede fijar responsablemente `N` sólo leyendo `render.yaml`.**
>
> **Riesgos/tradeoffs:** `trust proxy: true` o un `N` demasiado permisivo permite falsificar IP y eludir el límite.

Y `02-seguridad.md` cierra la puerta desde el otro lado:

> Los headers `Server: cloudflare`, `CF-RAY` y `x-render-origin-server: Render` confirman capas públicas, **pero no demuestran la cantidad ni semántica interna de hops**.

El commit `d9e8bb4` aplicó igual un valor fijo:

```js
if (process.env.RENDER === "true") {
  // Cloudflare y el load balancer de Render agregan dos saltos de proxy.
  server.set("trust proxy", 2)
}
```

El comentario **afirma** dos saltos. Ese número no fue medido en ninguna sesión de la auditoría, y los propios documentos dicen que no puede deducirse desde afuera.

**Por qué importa.** `trust proxy` decide qué entrada de `X-Forwarded-For` se convierte en `req.ip`, que es la clave del limiter de `/auth`:

- Si la cadena real tiene **más** de 2 hops, `req.ip` pasa a leer una posición del header que el cliente controla. El limiter de login deja de acotar y pasa a ser **evadible**: rotando el header se hace fuerza bruta sin límite. Es peor que el bug original.
- Si tiene **menos** de 2, sigue vigente el bucket compartido que F1-002 quería eliminar.

Sólo una de las tres posibilidades es correcta y no sabemos en cuál estamos.

**Qué no arregla esto.** No se puede resolver leyendo código ni consultando el deploy desde afuera: `X-Forwarded-For` es lo que el servidor *recibe*. Requiere instrumentar la app desplegada y observar el header real.

**Opciones, con su costo:**

1. **Medir y después fijar `N`.** Es lo que el plan pedía. Requiere un deploy instrumentado que registre `req.ips` de forma acotada. Es la única vía que cierra el hallazgo de verdad.
2. **`keyGenerator` que no dependa de adivinar `N`.** Para `/auth` la identidad no está disponible (es pre-login), pero se puede derivar la clave del header que Render/Cloudflare firman de forma confiable en vez del conteo de hops. Elimina la suposición a costa de acoplarse al proveedor.
3. **Revertir a `trust proxy` false** y aceptar el bucket global documentado, hasta poder medir. Conserva el bug original pero **no introduce** el riesgo de evasión.

La opción 1 es la correcta; la 3 es la posición segura mientras tanto. Lo que no se sostiene es dejar un número supuesto con un comentario que lo presenta como hecho.

## Corrección al inventario de dependencias

`02-seguridad.md` declara sus conteos como foto al 2026-07-30 y advierte que pueden cambiar. Ejecutado hoy:

| Árbol | Doc Fase 2 | Medido 2026-07-31 |
|---|---|---|
| Backend producción | 0 crít · 5 alt · 3 med · 1 baj · **9** | 0 crít · **4 alt** · **4 med** · 1 baj · **9** |
| Frontend total | 0 crít · 10 alt · 1 med · 1 baj · **12** | 0 crít · 10 alt · 1 med · 1 baj · **12** |

El movimiento del backend **reconcilia exactamente** con el fix F2-002: sale la Alta de `express-rate-limit@8.2.1` y entra una Media por `ip-address@10.1.0`, que es dependencia de la versión parcheada. El frontend es idéntico. **El inventario original era correcto.**

Cadenas confirmadas hoy, útiles para la decisión de upgrade:

```
path-to-regexp@8.3.0  ← router@2.2.0 ← express@5.2.1      (Alta, ReDoS)
lodash@4.17.21        ← hpp@0.2.3                          (Alta)
ip-address@10.1.0     ← express-rate-limit@8.2.2           (Media)
qs@6.14.1             ← express@5.2.1 / body-parser@2.2.1  (Media)
mongoose@9.0.2        directa                              (Alta, $nor en sanitizeFilter)
nodemailer@7.0.12     directa                              (Alta, fix exige major 9.x)
```

El análisis de alcanzabilidad de la Fase 2 sigue en pie: ninguna tiene camino desde input controlado por el usuario en el uso actual. `lodash` entra por `hpp`, que sí está montado — vale reevaluarlo cuando se decida el upgrade.

## Qué NO se pudo verificar

Honestidad sobre los límites de esta revisión:

- ~~**F1-002 / hop count real de Render.** Requiere deploy instrumentado. Es el R-001 de arriba.~~ **Medido el 2026-08-03: son 3 saltos, no 2.** Con el 2, `req.ip` resolvía una dirección de proxy compartida por todos, así que F1-002 nunca llegó a corregirse: el limiter siguió siendo global. Corregido a 3 y fijado con test.
- **Todo el frontend en runtime.** F1-003, F1-014 a F1-024 y el pipeline de voz necesitan navegador. Queda para los E2E de Fase 4.
- **F2-004 (gobernanza del proveedor de voz).** Depende de contrato y navegador concretos, no de código.
- **Alcanzabilidad de advisories.** Se revalidó por lectura, no explotando cada uno.
- **Comportamiento multi-instancia** del limiter (F2-005): requiere más de una réplica.

## Insumo para la Fase 4

Los scripts de esta verificación son el esqueleto natural de la suite de integración:

- Arranque del backend real contra `mongodb-memory-server` — ya funciona.
- Batería de IDOR con dos usuarios — ya cubre las tres rutas con `:id`.
- Regresión de F2-001 con los cuatro vectores, incluido el caso legítimo.
- Regresión de F2-003 comprobando 429 y que `GET` no se bloquea.
- Fail-fast de F1-001 como test de proceso.

Los hallazgos Medios confirmados (F1-004, F1-005, F1-006) deben entrar como **tests que hoy fallan a propósito** o como tests que documenten el comportamiento actual, según se decida corregirlos.
