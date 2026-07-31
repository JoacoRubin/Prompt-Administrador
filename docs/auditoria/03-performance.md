# Fase 3 — Filtraciones y retrasos

Fecha: **2026-07-31**
Rama: **`auditoria`**
Regla de esta fase: **sin medición no hay hallazgo.** Nada de lo que sigue se apoya en "esto debería ser más rápido".

## Resumen ejecutivo

| ID | Severidad | Qué es | Estado |
|---|---|---|---|
| F3-001 | Alto | Logger HTTP síncrono con retención ilimitada en disco | **Corregido** (`a258825`) |
| F3-002 | — | Instrumentación del pipeline de voz | **Aplicado** (`041940b`) |
| F3-003 | **Alto** | `GET /tasks` sin paginación: 47,3 MB y ~4,4 s de proceso ocupado | Abierto |
| F3-004 | Medio | Falta índice compuesto `{ userId: 1, createdAt: -1 }` | Abierto |
| F3-005 | Medio | Bundle único de 253,91 kB sin code splitting | Abierto |
| F3-006 | Medio | Cleanup incompleto de `SpeechRecognition` (leak de lifecycle) | Abierto |
| F3-007 | Medio | `apiCall` sin `AbortController` ni timeout | Abierto |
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

### Fix propuesto

Paginación real en el contrato de `GET /tasks` — `limit` con techo del servidor y cursor por `createdAt`/`_id`. Es un **cambio de contrato de API**: el cliente hoy asume que recibe todo y hace `setTasks(data)` directo. Requiere tocar `Home.jsx` en la misma tanda.

Alternativas descartadas: subir el límite del body no aplica (es respuesta, no request); comprimir baja bytes en red pero no el bloqueo de serialización, que es el costo dominante.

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

### Fix propuesto

Reemplazar `taskSchema.index({ userId: 1 })` por `taskSchema.index({ userId: 1, createdAt: -1 })`. El índice de un solo campo queda cubierto por el prefijo del compuesto, así que no hace falta mantener ambos. Requiere build de índice en Atlas sobre la colección existente.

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

## Qué hacer primero

Por relación impacto/esfuerzo, medido:

1. **F3-003 — paginar `GET /tasks`.** Es el único hallazgo Alto abierto de esta fase y el único que cambia el orden de magnitud. Cuesta un cambio de contrato coordinado cliente/servidor.
2. **F3-004 — índice compuesto.** Barato, sin cambio de contrato, y es el que hace eficiente el `limit` de F3-003 una vez que exista. Hacerlo *junto* con el 1, no antes ni en su lugar.
3. **F3-006 y F3-007 — lifecycle.** Corrigen pérdida de datos y silencio ante fallos, no velocidad.
4. **F3-005 — code splitting.** Mejora real y acotada, pero no hay urgencia con 80 kB gzip.
