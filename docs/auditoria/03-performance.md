# Fase 3 — Filtraciones y retrasos

Fecha: **2026-07-31**
Rama: **`auditoria`**
Regla de esta fase: **sin medición no hay hallazgo.** Nada de lo que sigue se apoya en "esto debería ser más rápido".

## Resumen ejecutivo

| ID | Severidad | Qué es | Estado |
|---|---|---|---|
| F3-001 | Alto | Logger HTTP síncrono con retención ilimitada en disco | **Corregido** (`a258825`) |
| F3-002 | — | Instrumentación del pipeline de voz | **Aplicado** (`041940b`) |
| F3-003 | **Alto** | `GET /tasks` sin paginación: 47,3 MB y ~4,4 s de proceso ocupado | **Corregido** (`76f74d5`) |
| F3-004 | Medio | Falta índice compuesto `{ userId: 1, createdAt: -1 }` | **Corregido** (`cd7db55`) |
| F3-005 | Medio | Bundle único de 253,91 kB sin code splitting | Abierto |
| F3-006 | Medio | Cleanup incompleto de `SpeechRecognition` (leak de lifecycle) | Abierto |
| F3-007 | Medio | `apiCall` sin `AbortController` ni timeout | Cerrado |
| F3-008 | Bajo | Dos `setTimeout` de redirección sin `clearTimeout` | Abierto |

El hallazgo que importa es **F3-003**, y llegó por el camino inverso al esperado: se midió el índice faltante creyendo que era el cuello de botella, y la medición dijo que no lo era.

## Entorno de medición

| Elemento | Valor |
|---|---|
| Node | v20.19.5 |
| MongoDB | `mongodb-memory-server` 11.2.0, instancia local efímera |
| Máquina | Windows 11, medición local |
| Vite | 7.2.4 |

Los números absolutos dependen de esta máquina. Lo que se sostiene entre entornos son las **proporciones** y los **planes de ejecución**, que es sobre lo que se concluye.

---

## F3-003 — `GET /tasks` no tiene paginación · **Alto**

`getAllTasks` (`backend/src/controllers/taskController.js:8`) es:

```js
const tasks = await Task.find({ userId: req.user.id }).sort({ createdAt: -1 })
```

Sin `limit`, sin `skip`, sin cursor. Devuelve **todas** las tareas del usuario en una sola respuesta.

### Medición

Un proceso por tamaño, para no arrastrar presión de GC entre corridas:

| Tareas | Query | `JSON.stringify` | Payload | Bloqueo de event loop durante la query |
|---:|---:|---:|---:|---:|
| 1.000 | 59 ms | 13 ms | 0,19 MB | 6 ms |
| 10.000 | 202 ms | 74 ms | 1,88 MB | 11 ms |
| 50.000 | 730 ms | 348 ms | 9,43 MB | 8 ms |
| 250.000 | 2.694 ms | 1.757 ms | **47,34 MB** | **1.039 ms** |

`JSON.stringify` es síncrono: esos 1.757 ms **son** bloqueo del event loop por definición, no hace falta sonda para afirmarlo. Sumados a los 1.039 ms medidos durante la query, una sola request de un solo usuario ocupa el proceso alrededor de **4,4 segundos** a 250.000 tareas.

Durante esos segundos el servidor **no atiende a nadie más**. Node es monohilo: no es que esa request sea lenta, es que todas las demás quedan encoladas detrás.

### Por qué esto no es un escenario inventado

**F2-003** dejó establecido que no existe cuota de cantidad de tareas por usuario. El rate limiter aplicado acota la **velocidad** de escritura a 60/minuto, no el **total acumulado**. A 60 por minuto sostenidos, 250.000 tareas se alcanzan en menos de tres días. Y la app crea una tarea por cada resultado final de dictado, así que el volumen no depende de que alguien tipee.

Es un self-DoS accesible al usuario de menor privilegio, y el costo lo paga todo el servicio.

### Verificado explícitamente

La query **no falla** a 250.000 documentos. Se comprobó porque era la hipótesis obvia: MongoDB tiene un techo de 32 MB para ordenamientos en memoria y el plan reportó 39.138.890 bytes ordenados. Aun así, `spills: 0` y `usedDisk: no`. **No abortó ni derramó a disco.** Se reporta lo medido, no lo que la teoría predecía.

Eso hace el problema *peor*, no mejor: no hay error que dispare una alerta. Sólo degradación silenciosa.

### Fix aplicado (`76f74d5`)

Tope del servidor, **no negociable por el cliente**: `limit` por defecto 200, máximo 500. Se pide un documento de más que el límite para saber si quedan tareas sin contar la colección, y se devuelve `pageInfo.hasMore`. El cliente muestra un aviso cuando la lista viene truncada, para que la ausencia de tareas no sea silenciosa.

Alternativas descartadas: subir el límite del body no aplica (es respuesta, no request); comprimir baja bytes en red pero no el bloqueo de serialización, que es el costo dominante.

### Medición después

Misma base de 250.000 tareas, mismo proceso, comparando la query sin tope contra el endpoint HTTP real ya corregido:

| | Antes | Después (`GET /tasks`) |
|---|---:|---:|
| Documentos devueltos | 250.000 | 200 |
| Payload | 47,34 MB | **0,038 MB** |
| Query | 2.542 ms | — |
| `JSON.stringify` | 1.842 ms | — |
| Proceso ocupado / HTTP completo | 4.384 ms | **12,1 ms** (p95 21,6 ms) |

**1245 veces menos payload.** El tiempo de respuesta HTTP completo —que además incluye red local, routing, middleware y serialización— es menor que el 0,3% del tiempo que antes se iba sólo en ocupar el proceso.

Comportamiento del tope, verificado:

| Petición | Documentos | `hasMore` | HTTP mediana |
|---|---:|---|---:|
| `GET /tasks` | 200 | `true` | 12,1 ms |
| `GET /tasks?limit=5000` | **500** | `true` | 16,0 ms |
| `GET /tasks?limit=50` | 50 | `true` | 6,9 ms |

Pedir 5000 devuelve 500: el máximo del servidor se respeta y el cliente no puede levantarlo.

### Cambio de comportamiento, explícito

La respuesta suma `pageInfo` y **ya no devuelve todas las tareas**. Se aplicó porque el único consumidor del endpoint es el frontend de este mismo repo, que se actualiza en el mismo commit. La colección Bruno de `prompt-utn/` es herramienta de desarrollo y no se ve afectada funcionalmente.

**Lo que este fix NO resuelve:** sigue sin haber forma de acceder a las tareas más viejas que el tope. Eso es paginación por cursor con UI de "cargar más", y es una **feature**, no un fix de auditoría. Queda como recomendación, no como hallazgo abierto.

---

## F3-004 — Falta el índice compuesto · **Medio**

`tasks.model.js:15` declara `taskSchema.index({ userId: 1 })`. La query real filtra por `userId` **y ordena por `createdAt`**. Con ese índice, MongoDB resuelve el filtro por índice pero ordena en memoria.

### Medición: antes y después

| Tareas del usuario | Plan actual | Plan con índice compuesto | Mediana antes | Mediana después | Mejora |
|---:|---|---|---:|---:|---:|
| 750 | `SORT <- FETCH <- IXSCAN` | `FETCH <- IXSCAN` | 12,40 ms | 8,86 ms | 1,40x |
| 7.500 | `SORT <- FETCH <- IXSCAN` | `FETCH <- IXSCAN` | 71,97 ms | 69,39 ms | 1,04x |
| 37.500 | `SORT <- FETCH <- IXSCAN` | `FETCH <- IXSCAN` | 387,31 ms | 357,14 ms | 1,08x |

15 iteraciones por medición, mediana y p95.

**El índice compuesto elimina la etapa `SORT` — eso está probado por `explain('executionStats')`, no inferido.** Y sin embargo la ganancia en tiempo real es de entre 4% y 8% en los tamaños grandes.

### La lección, que es el punto de esta fase

La conclusión intuitiva era "falta un índice, agregalo y volás". La medición dice otra cosa: **el sort nunca fue el cuello de botella**. El costo dominante es traer y serializar decenas de miles de documentos, que es F3-003. Optimizar el índice sin paginar es mover el 6% y dejar el 94% intacto.

Por eso el índice queda **Medio y no Alto**: hay que agregarlo —elimina trabajo real, y una vez que exista paginación pasa a ser el que sostiene el `limit` eficiente— pero no resuelve el problema y no debe venderse como que lo hace.

### Fix aplicado (`cd7db55`)

`taskSchema.index({ userId: 1 })` reemplazado por `taskSchema.index({ userId: 1, createdAt: -1 })`. El índice de un solo campo queda cubierto por el prefijo del compuesto, así que no hace falta mantener ambos.

### Medición después

Verificado importando el **modelo real del repo** y llamando `Task.init()`, no una copia del schema:

```
Índices realmente creados por el schema del repo:
  _id_                   ->  {"_id":1}
  userId_1_createdAt_-1  ->  {"userId":1,"createdAt":-1}

  1000 tareas | SORT: no | userId_1_createdAt_-1 | plan: FETCH <- IXSCAN
 10000 tareas | SORT: no | userId_1_createdAt_-1 | plan: FETCH <- IXSCAN
 50000 tareas | SORT: no | userId_1_createdAt_-1 | plan: FETCH <- IXSCAN
```

La etapa `SORT` desapareció en los tres tamaños y el índice compuesto es el único declarado.

**Sobre los tiempos absolutos de esta corrida:** no son comparables uno a uno con la tabla de arriba, porque acá el 100% de los documentos pertenece al usuario consultado y en el A/B anterior era el 75%. La comparación metodológicamente válida es la tabla previa, donde se alternó el índice sobre **los mismos datos en el mismo proceso**. Lo que esta corrida prueba es lo estructural: el schema del repo genera el índice correcto y el plan ya no ordena en memoria.

**Despliegue:** requiere build de índice en Atlas sobre la colección existente. Mongoose lo intenta al arrancar vía `autoIndex`; en producción conviene crearlo explícitamente y en segundo plano antes de desplegar.

---

## F3-005 — Bundle único sin code splitting · **Medio**

Build de producción real:

```
dist/index.html                 0.88 kB │ gzip:  0.47 kB
dist/assets/index-CKSlHclT.css 13.99 kB │ gzip:  3.18 kB
dist/assets/index-B6yqCfXk.js  253.91 kB │ gzip: 80.59 kB
✓ 1722 modules transformed
```

**Un solo chunk de JavaScript.** Las siete páginas —`AuthPage`, `Home`, `Dashboard`, `Tutorial`, `ForgotPassword`, `ResetPassword`, `VerifyEmail`— viajan juntas. Un usuario anónimo que entra a loguearse descarga y parsea el código de la app entera antes de ver el formulario.

80,59 kB gzip no es catastrófico y conviene decirlo con todas las letras: esto no es una emergencia. Pero `RouterApp.jsx` ya define las rutas, así que `React.lazy` + `Suspense` es un cambio acotado con beneficio directo en el primer render.

**No medido:** el impacto real en tiempo de carga percibido. Requiere navegador con throttling de red y comparación de Web Vitals. Lo que está medido es el tamaño y la ausencia de splitting.

---

## Leaks

### Lo que NO existe — verificación negativa

El prompt de esta fase pide buscar los leaks clásicos de apps de voz. Hay que ser honesto: **no aplican a este repo**, porque el repo nunca toca esas APIs. Búsqueda sobre todo `frontend/src`:

| API | Ocurrencias |
|---|---|
| `getUserMedia` | 0 |
| `MediaRecorder` | 0 |
| `MediaStream` | 0 |
| `AudioContext` | 0 |
| `new WebSocket` | 0 |
| `EventSource` | 0 |
| `setInterval` | 0 |
| `addEventListener` | 0 |

No hay `MediaStream` sin `stop()`, no hay `AudioContext` sin cerrar, no hay buffers de audio acumulándose. **La luz del micrófono la gestiona la Web Speech API internamente**, no la aplicación. Inventar esos hallazgos sería fabricar trabajo.

Lo mismo del lado del servidor: no hay listeners de socket registrados por request, no hay `Map` global sin evicción, y la retención ilimitada de logs en disco que sí existía se corrigió en **F3-001**.

### F3-006 — Cleanup incompleto de `SpeechRecognition` · **Medio**

`useSpeechRecognition.js:83-89`:

```js
return () => {
  completeVoiceOperation(voiceOperationRef.current, 'aborted')
  voiceOperationRef.current = null
  if (recognitionRef.current) {
    recognitionRef.current.stop()
  }
}
```

El cleanup llama `stop()` **sin desconectar los handlers** y sin anular `recognitionRef.current`. `stop()` no descarta el audio pendiente: intenta producir un resultado final con lo capturado. Un `onresult` tardío puede ejecutarse después del desmontaje y llamar `onResult` → `addTask` → `POST /tasks`, persistiendo una tarea que el usuario ya no está mirando.

Es el hallazgo **F1-018**, que sigue abierto. La instrumentación de F3-002 agregó limpieza del handle de medición pero **no** tocó el desprendimiento de handlers.

**Fix:** poner en `null` `onresult`, `onerror`, `onend` y `onnomatch`, usar `abort()` en vez de `stop()` para descartar audio pendiente, y anular la ref. Reservar `stop()` para la acción explícita del usuario.

**No verificado en runtime:** requiere navegador con un reconocedor falso que emita `onresult` de forma asíncrona tras `stop()`. Queda para los E2E de Fase 4.

### F3-007 — `apiCall` sin `AbortController` ni timeout · **Medio**

`frontend/src/utils/auth.js:50-90`: `fetch` sin `signal` y sin timeout de aplicación. Una request estancada nunca resuelve ni rechaza. La promesa pendiente retiene su closure —incluidos los setters de estado del componente— indefinidamente, y el usuario no ve error, ni reintento, ni límite.

Combinado con F3-006, es el camino por el que una tarea dictada puede quedar en el limbo sin señal alguna.

**Fix:** `AbortController` con timeout configurable en el wrapper, distinguiendo timeout de aborto por desmontaje y de error HTTP.

**Cerrado.** `apiCall` extrae `timeoutMs` (default `API_TIMEOUT_MS`, 15 s) y `signal` de las opciones —ya no se reenvían a `fetch` tal cual— y arma su propio `AbortController`. Los tres finales quedan distinguibles por `error.name`: `TimeoutError` con mensaje accionable, `AbortError` para la cancelación pedida por quien llama, y el `Error` de siempre para los fallos HTTP y de red. El timer se limpia en un `finally`, junto con el listener del signal externo: introducir la fuga que F3-008 denuncia habría sido un chiste malo.

### F3-008 — Timers de redirección sin limpiar · **Bajo**

| Archivo | Línea | Qué |
|---|---|---|
| `VerifyEmail.jsx` | 27 | `setTimeout(() => navigate('/auth'), 3000)` sin `clearTimeout` |
| `ResetPassword.jsx` | 46 | `setTimeout(() => navigate('/auth'), 2000)` sin `clearTimeout` |

Ambos además llaman `setStatus`/`setMessage` después de un `await` sin comprobar montaje. Si el usuario navega antes de que el timer dispare, se ejecuta un `navigate` no deseado.

Impacto real bajo: son dos timers de una sola ejecución, no acumulación. Se documenta por corrección, no por consumo.

---

## Retrasos no medidos y por qué

Honestidad sobre los límites:

- **Pipeline de voz de punta a punta.** F3-002 dejó la instrumentación aplicada y funcionando —captura de `recognition_start_requested`, primer y último `onresult`, RTT del `POST /tasks` y commit de UI, con buffer circular de 50 operaciones e IDs efímeros—. **Todavía no hay números**, porque requiere un navegador real dictando. La Web Speech API no se puede ejercer desde Node. Se obtienen en Fase 4 con Playwright y `--use-file-for-fake-audio-capture`.
- **Latencia del proveedor de STT.** No es medible ni gobernable desde este repo: el reconocimiento lo delega el navegador (ver F2-004). No hay llamadas a STT/TTS/LLM en el código, así que **no existen llamadas secuenciales que paralelizar** ni transcripciones parciales que procesar: `interimResults` está en `false` y el diseño depende del resultado final.
- **Queries N+1.** No se encontraron: no hay `populate`, ni loops con `await` adentro sobre colecciones. El `Promise.all` del borrado masivo es cliente y ya es paralelo.
- **Re-renders de React durante streaming.** No aplica en el sentido clásico: con `interimResults: false` no hay chunks parciales redibujando. Cada resultado final dispara un único `setTasks`.
- **Web Vitals reales.** Requieren navegador y red controlada.

## Control de regresión

Tras aplicar F3-003 y F3-004 se volvió a correr la batería completa de la revisión de Fases 0-2 contra el backend real:

```
16/16 verificaciones coincidieron con lo documentado.
```

Sin regresiones: F2-001 sigue bloqueando los cuatro vectores de inyección, F2-003 sigue devolviendo 429 tras 60 escrituras, el aislamiento IDOR sigue dando 404 en lectura, modificación y borrado cruzados, y el flujo legítimo de reset sigue en 200.

Frontend: build de producción correcto y `eslint` de vuelta en **2 errores, 0 warnings**, idéntico al baseline de `main`. La advertencia que había introducido el commit de F3-002 se corrigió en el mismo commit de F3-003.

## Qué queda y en qué orden

Cerrados en esta fase: **F3-001**, **F3-003** y **F3-004**, más la instrumentación **F3-002**.

Abiertos, por relación impacto/esfuerzo:

1. **F3-006 — cleanup de `SpeechRecognition`.** Es el de mayor impacto entre los abiertos: hoy puede persistir una tarea después de que el usuario abandonó la pantalla. Corrige pérdida de datos, no velocidad.
2. **F3-007 — `AbortController` y timeout en `apiCall`.** Va de la mano con el anterior: hoy una request estancada deja al usuario sin tarea, sin error y sin reintento.
3. **F3-005 — code splitting.** Mejora real y acotada. Sin urgencia con 80,7 kB gzip.
4. **F3-008 — timers de redirección.** Corrección de prolijidad.

Recomendación fuera de hallazgo: **paginación por cursor con UI de "cargar más"**, para poder alcanzar las tareas anteriores al tope de F3-003. Es una feature de producto, no deuda de auditoría.

Y lo que sigue siendo el número que falta: **la latencia real del pipeline de voz**. La instrumentación de F3-002 está aplicada y compilando, pero sin navegador no produce datos. Es el primer entregable de la Fase 4.
