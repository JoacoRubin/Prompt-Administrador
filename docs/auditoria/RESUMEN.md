# Auditoría técnica — Resumen final

**Proyecto:** Administrador de tareas por voz (MERN)
**Rama:** `auditoria` · **Base:** `main`
**Fecha de cierre:** 2026-07-31
**Alcance:** 54 archivos, +9.877 / −285 líneas, 25 commits

---

## Verificación de cierre

Salida real, sin editar, del 2026-07-31.

```
########## BACKEND ##########
 Test Files  9 passed (9)
      Tests  140 passed (140)
   Duration  72.75s

########## FRONTEND ##########
 Test Files  4 passed (4)
      Tests  98 passed (98)
   Duration  6.32s

########## E2E ##########
  19 passed (51.7s)

########## LINT ##########
✖ 2 problems (2 errors, 0 warnings)

########## BUILD ##########
dist/index.html                 0.88 kB │ gzip:  0.47 kB
dist/assets/index-Bi1fHmD7.css 14.15 kB │ gzip:  3.22 kB
dist/assets/index-CAQgESjt.js  254.14 kB │ gzip: 80.73 kB
✓ built in 3.68s
```

**257 tests, todos en verde.** Los 2 errores de `eslint` son previos a la auditoría y están presentes en `main`; se verificó que la auditoría no agregó ninguno.

---

## Qué se arregló

### Crítico

| ID | Qué era | Verificación |
|---|---|---|
| **F2-001** | **Toma de cuenta anónima por inyección NoSQL.** El sanitizador se montaba antes de `express.json`, así que nunca veía el body; y aunque lo viera, copiaba claves `$` sin rechazarlas. `resetPassword` insertaba el token crudo en la query: `{"token":{"$ne":null}}` cambiaba la contraseña de una cuenta ajena con reset vigente. | Ejecutado contra el backend real: los 5 operadores dan 400, la contraseña de la víctima queda intacta (`bcrypt.compare` = true), la víctima sigue pudiendo entrar, **no se consulta la base** con token inválido, y el flujo legítimo sigue en 200. |

### Altos

| ID | Qué era | Verificación |
|---|---|---|
| **F1-001** | El servidor abría el puerto antes de conectar a Mongo y quedaba vivo sin base, sin reintentar. | Test de proceso: el puerto **nunca** se abre, salida con código 1, sin colgarse. |
| **F1-002** | `trust proxy` en `false` detrás de Render: el limiter de `/auth` usaba la IP del proxy como clave única. | Configurado, pero **con una salvedad grave**: ver R-001. |
| **F1-003** | El borrado masivo usaba `Promise.all`; ante fallo parcial no reconciliaba y dejaba visibles tareas ya borradas. | `Promise.allSettled`, filtra sólo los IDs cumplidos y avisa cuántos fallaron. Cubierto por test de componente. |
| **F2-002** | `express-rate-limit@8.2.1`, afectado por GHSA-46wh-pxpv-q5gq: un cliente podía provocar 429 para todos los IPv4. | `8.2.2` instalado y lockeado. Test que fija el piso de versión. |
| **F2-003** | Sin límite de escritura de tareas: cualquier usuario registrado podía crecer la base sin techo. | Medido: 60 escrituras y 429 en la 61. Las lecturas no se bloquean y el límite es por usuario, no global. |
| **F3-001** | Logger HTTP síncrono que escribía a disco sin retención, y volcaba URL con tokens, IP y User-Agent. | Una línea JSON a stdout, plantilla de ruta en vez de URL, cero headers/body/credenciales. Test de contrato. |
| **F3-003** | `GET /tasks` devolvía la colección entera. Medido a 250.000 tareas: **47,34 MB** y **4.384 ms** de proceso ocupado, que en Node bloquean a todos los demás clientes. | Tope de servidor no negociable (200 por defecto, 500 máximo) y `pageInfo.hasMore`. Medido después: **0,038 MB y 12,1 ms**. |

### Medios corregidos en el camino

| ID | Qué |
|---|---|
| **F1-015** | El borrado masivo hacía `setTasks([])` incondicional y borraba de la UI tareas creadas durante la operación. Resuelto junto con F1-003. |
| **F3-004** | Faltaba el índice compuesto `{ userId: 1, createdAt: -1 }`: la query ordenaba en memoria. Verificado contra el plan de ejecución real. |
| **F2-011 / F2-012 (parcial)** | El mail de alerta interpolaba URL y User-Agent sin escapar. Ahora escapa HTML y ya no incluye IP ni User-Agent. |

---

## Lo que la auditoría produjo además

- **Instrumentación del pipeline de voz** (F3-002): buffer circular de 50 operaciones, identificadores efímeros, sin telemetría y sin transcripciones. Bajo test, incluido uno que verifica que el snapshot **no contiene** `transcript`, `token`, `userId`, `email` ni `password`.
- **Suite de 257 tests** desde cero, con CI en GitHub Actions.
- **Seis documentos** de auditoría, uno por fase.

---

## Riesgo abierto que exige decisión

### R-001 — `trust proxy = 2` fijado sin medir · **Alto**

Es el hallazgo más incómodo del cierre, y sale de revisar la auditoría contra sí misma.

El plan de corrección de F1-002, escrito en `01-bugs.md`, decía:

> **Paso previo obligatorio:** medir en el despliegue real la cadena de proxies. **No se puede fijar responsablemente `N` sólo leyendo `render.yaml`.**

Y `02-seguridad.md`:

> Los headers `Server: cloudflare` y `x-render-origin-server: Render` confirman capas públicas, **pero no demuestran la cantidad ni semántica interna de hops**.

El commit `d9e8bb4` aplicó igual un valor fijo, con un comentario que afirma dos saltos:

```js
if (process.env.RENDER === "true") {
  // Cloudflare y el load balancer de Render agregan dos saltos de proxy.
  server.set("trust proxy", 2)
}
```

**Ese número nunca se midió.**

Por qué importa: `trust proxy` decide qué entrada de `X-Forwarded-For` se convierte en `req.ip`, que es la clave del limiter de `/auth`. Si la cadena real tiene **más** de 2 hops, `req.ip` pasa a leer una posición que el cliente controla y el rate limit de login se vuelve **evadible** — peor que el bug original. Si tiene **menos**, sigue el bucket compartido que F1-002 quería eliminar.

No se puede cerrar desde el repo: `X-Forwarded-For` es lo que el servidor *recibe*. Requiere un deploy instrumentado.

**Opciones:** (1) medir y después fijar `N` —lo correcto—; (2) `keyGenerator` que no dependa de adivinar hops; (3) volver a `trust proxy` false, que conserva el bug original pero **no** introduce el riesgo de evasión.

## CERRADO el 2026-08-03 — se tomó la opción (1)

Se desplegó la sonda `proxy_chain_probe` con `LOG_PROXY_CHAIN=true` y se midió contra el Render real. **Siete muestras consecutivas entrando por el edge público, sin una sola variación:**

```json
{"event":"proxy_chain_probe","forwardedCount":3,"trustProxy":2,
 "ipsLength":2,"resolvedFromRight":1,"sample":3,"last":false}
```

**La cadena tiene 3 saltos, no 2.** Sin `X-Forwarded-For` del cliente, la infraestructura agrega `[IP-del-cliente, proxy-1, proxy-2]`.

**El riesgo real era el opuesto al que se temía.** Con `trust proxy = 2`, Express resolvía `proxy-1` —`resolvedFromRight: 1` lo confirma—, que es la **misma dirección para todos los clientes**:

- **No era evadible.** Un `X-Forwarded-For` inyectado por el cliente queda a la izquierda de lo que Express recorre, así que nunca se leía.
- **Sí estaba degradado**, y de una forma que importa: el límite de `/auth` —15 por ventana— era **global**, compartido por todos. Un solo abusador dejaba a la aplicación entera sin poder iniciar sesión. Es exactamente el bucket compartido que F1-002 quería eliminar, o sea que F1-002 nunca llegó a corregirse de verdad.

**Corregido a `trust proxy = 3`**, con test de regresión en `backend/tests/unit/trustProxy.test.js` que fija el número exacto. No un rango: un valor **mayor** a 3 sí alcanzaría posiciones que el cliente puede inyectar, y ahí sí el límite se volvería evadible.

Que nadie notara el error durante dos semanas tiene una causa concreta: **ningún test fijaba ese valor.** Ahora sí.

---

## Qué quedó pendiente, y por qué

### Requieren decisión de producto, legal o infraestructura

| ID | Sev. | Por qué no se tocó |
|---|---|---|
| **F2-004** | Alto | Gobernanza del proveedor de voz. La app delega el reconocimiento al navegador; no se puede garantizar dónde se procesa ni cuánto se retiene el audio. Exige elegir entre local-only, STT propio gobernado, o consentimiento informado. Un ERP dictado contiene PII casi siempre. |
| **F2-013** | Medio | Retención de transcripciones. No hay TTL, borrado de cuenta ni política de backups. Depende de decisión legal. |
| **F1-011 / F2-010** | Medio | El chequeo de `isVerified` está comentado. Activarlo sin migrar las cuentas históricas deja usuarios existentes afuera. |

### Medios y Bajos documentados sin corregir

Se decidió no tocarlos para no ampliar la superficie de cambio. Los que tienen test fijan su comportamiento actual, así que si alguien los arregla, la suite falla y lo obliga a actualizarla a conciencia.

| ID | Qué | ¿Test? |
|---|---|---|
| F1-004 | Body ausente devuelve 500 en vez de 400/415 | ✅ |
| F1-005 | JSON malformado devuelve HTML, no JSON | ✅ |
| F1-006 | Acepta texto de solo espacios; `PATCH text:null` persiste contra el `required` del schema | ✅ |
| F1-023 | Payload base64url rompe `atob` en el cliente | ✅ |
| F1-007 a F1-014, F1-017, F1-018, F1-021, F1-022, F1-024, F1-025 | Correctitud varia | Parcial |
| F2-005 a F2-009, F2-014 a F2-017 | Seguridad de defensa en profundidad | Parcial |
| F3-005 | Bundle único de 254 kB sin code splitting | ❌ |
| F3-008 | Dos `setTimeout` de redirección sin `clearTimeout` | ❌ |

### Corregidos después de cerrar la auditoría

Sus tests dejaron de afirmar la carencia y ahora afirman la corrección.

| ID | Qué era | Dónde se cerró |
|---|---|---|
| F1-016 | Sólo se procesaba el último resultado del evento de voz | `9f68bd1` |
| F3-006 | Cleanup de `SpeechRecognition` sin desconectar handlers: resultado tardío tras desmontar | `9f68bd1` |
| F1-019 | Un POST fallido tras dictar perdía la tarea en silencio | Aviso con reintento en `Home` |
| F1-020 | Errores de micrófono sin explicación visible; botón habilitado sin soporte | Error tipado en el hook, botón deshabilitado sin soporte |
| F3-007 | `apiCall` sin `AbortController` ni timeout | Timeout configurable (15 s por defecto) y `TimeoutError` / `AbortError` distinguibles |

---

## Riesgos residuales conocidos

1. ~~**R-001 — `trust proxy` sin medir.**~~ **CERRADO el 2026-08-03.** Medido con la sonda `proxy_chain_probe`: la cadena tiene 3 saltos, no 2. No era evadible como se temía, pero el límite de `/auth` era **global en vez de por cliente**. Corregido a `trust proxy = 3` con test de regresión. Ver la sección de R-001 más arriba.
2. **Sin cuota de almacenamiento por usuario.** F2-003 acotó la *velocidad* de escritura a 60/minuto, no el *total*. A ese ritmo, 250.000 tareas se alcanzan en menos de tres días. F3-003 protege la lectura, pero la base sigue creciendo sin techo.
3. **Sin acceso a las tareas anteriores al tope.** El tope de F3-003 corta en 500; no hay paginación por cursor para alcanzar las más viejas. Es una feature faltante, no deuda de auditoría, pero es una limitación real hoy.
4. **Tokens de verificación y reset guardados en claro** (F2-009), y el de verificación sin expiración pese a que el mail promete 24 horas (F1-010).
5. **JWT sin revocación** (F2-006): un token robado sirve hasta expirar aunque el usuario cierre sesión o cambie la contraseña.
6. **9 advisories en el árbol de producción del backend** (4 altas) y 12 en el frontend (10 altas, casi todas de tooling). El análisis de alcanzabilidad no encontró camino desde input controlado por el usuario, pero "no alcanzable hoy" no es "ignorable".
7. **El lint no bloquea en CI.** Arrastra 2 errores previos a la auditoría.
8. **`express-mongo-sanitize` y `xss-clean` declarados y nunca importados** (F2-017). `xss-clean` está deprecado. Dan una falsa sensación de protección.

---

## Lo que NO pude verificar

Vale más decirlo que poner un check falso.

- **La latencia real del pipeline de voz.** La instrumentación de F3-002 está aplicada, compilando y bajo test, pero **no produjo un solo número**. Medirla exige dictado humano en un navegador con reconocimiento real; la Web Speech API no se puede ejercer desde Node y Chromium headless no lleva el servicio de transcripción. Es el número que la Fase 3 pedía y que sigue faltando.
- **R-001.** Requiere deploy instrumentado.
- **La cadena de proxies de Render y el comportamiento multi-instancia del limiter** (F2-005): requieren la topología real y más de una réplica.
- **Web Vitals y carga percibida** (F3-005). Está medido el tamaño del bundle y confirmada la ausencia de code splitting; no el impacto en tiempo percibido.
- **La calidad del reconocimiento de voz.** Los E2E inyectan un `SpeechRecognition` determinista. Se prueba todo lo que ocurre **desde** que hay una transcripción, no la transcripción misma.
- **El comportamiento en producción de los fixes.** Todo se verificó en local contra MongoDB en memoria. Nada se probó contra Atlas, Render ni Vercel.
- **Los `curl` ofensivos de `02-seguridad.md`** contra un entorno desplegado: no se ejecutaron. Los equivalentes sí corrieron contra el backend real en local.
- **Los advisories uno por uno.** La alcanzabilidad se revalidó por lectura, no explotando cada CVE.

---

## Los 5 próximos pasos, por impacto/esfuerzo

### 1. ~~Medir la cadena de proxies de Render y cerrar R-001~~ — hecho
**Cerrado el 2026-08-03.** Se hizo exactamente eso: middleware acotado, deploy instrumentado, siete muestras, y recién después se fijó `N = 3`. El rate limit de login no era evadible; era global. Ahora es por cliente, y hay un test que lo fija.

### 2. Definir cuota de tareas por usuario
**Impacto: alto · Esfuerzo: bajo.** F3-003 protege la lectura pero la base sigue creciendo sin techo, y la app crea una tarea por cada dictado. Un límite de cantidad por usuario más longitud máxima de `text` cierra el hueco que F2-003 dejó abierto a propósito.

### 3. Resolver F2-004: gobernanza del procesamiento de voz
**Impacto: alto · Esfuerzo: medio.** Es el otro Alto abierto y el único con aristas legales. Hay que decidir entre local-only, STT propio con contrato y región, o consentimiento informado que declare la dependencia del navegador. No se puede imponer desde el código sin esa decisión.

### 4. ~~Cerrar el lifecycle del flujo de voz: F3-006 y F3-007~~ — hecho
**Cerrado después de la auditoría.** F3-006 desconecta los handlers y usa `abort()` en el cleanup (`9f68bd1`); F3-007 le dio a `apiCall` un `AbortController` con timeout configurable, distinguiendo timeout, aborto y error HTTP. Con F1-019 y F1-020 encima, una tarea dictada ya no puede quedar en el limbo: si el POST falla o se estanca, se avisa y se puede reintentar.

### 5. ~~Convertir el lint en gate~~ y unificar el contrato de errores
**El lint ya es gate.** `continue-on-error` se sacó del job de CI: `npm run lint` termina en 0. Para llegar ahí se sacó `coverage/` del alcance —es salida generada— y se declararon globals de Node en configuración y tests, que usan `process.env` legítimamente.

Queda el contrato de errores: **falta el error middleware JSON** que cierra F1-004 y F1-005 de una sola vez. Hoy un contrato inválido devuelve 500 y un JSON malformado devuelve HTML que el cliente no sabe leer.

---

## Índice de documentos

| Documento | Contenido |
|---|---|
| `00-mapa.md` | Reconocimiento: módulos, flujo de voz, modelos, superficie de API, qué no existe |
| `00b-verificacion-fases-0-2.md` | Revisión ejecutada de las fases 0-2, 16/16 comprobaciones, hallazgo R-001 |
| `01-bugs.md` | 25 hallazgos de correctitud |
| `02-seguridad.md` | 17 hallazgos de seguridad con procedimiento de verificación |
| `03-performance.md` | 8 hallazgos de leaks y latencia, con mediciones antes y después |
| `04-tests.md` | Suite de tests, cobertura, CI y los tres fallos que aparecieron |
| `RESUMEN.md` | Este documento |
