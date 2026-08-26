# Asistente de voz

Convierte comandos hablados en operaciones sobre tareas: transcribe, entiende,
decide y contesta hablando.

Es un servicio Python que se suma al proyecto **Prompt-Administrador** sin
tocarle una línea al backend Node ni a sus 384 tests. Se enchufa como un cliente
HTTP más, igual que el frontend React.

```
🎤 audio
   │
   ├─▶ [1] TRANSCRIPCIÓN     Whisper local (faster-whisper, CPU)
   │       audio ─▶ texto + confianza + latencia
   │
   ├─▶ [2] COMPRENSIÓN       Gemini con salida estructurada  ◀── único punto con LLM
   │       texto ─▶ ComandoVoz{intención, entidades, confianza}
   │
   ├─▶ [3] RESOLUCIÓN        Solapamiento de tokens, sin LLM
   │       "la de la reunión" ─▶ tarea concreta, o ambigüedad declarada
   │
   ├─▶ [4] DECISIÓN          Política determinista, sin LLM
   │       ─▶ EJECUTAR │ CONFIRMAR │ ACLARAR │ RECHAZAR
   │
   ├─▶ [5] EJECUCIÓN         HTTP contra el backend Node existente
   │
   └─▶ [6] LOCUCIÓN          edge-tts, voz es-AR-TomasNeural
           texto ─▶ mp3
```

---

## La decisión que ordena todo: el LLM propone, el dominio decide

El modelo de lenguaje entra al sistema por **un solo lugar** — el puerto
`Comprensor` — y sale convertido en un objeto tipado con vocabulario cerrado.
De ahí en adelante no hay inferencia: hay reglas, en
[`dialogo/domain/politica.py`](src/asistente_voz/dialogo/domain/politica.py),
que se leen de arriba abajo.

Por qué importa, en concreto:

| Con el LLM decidiendo | Con el dominio decidiendo |
|---|---|
| "Borró la tarea equivocada" → *el modelo se confundió* | → una línea de código explica por qué |
| Corregir = tocar un prompt y rezar | Corregir = escribir un test que falle |
| Testear = gastar tokens y aceptar variabilidad | 190 tests de dominio en 1,2 s sin red |
| Auditar = leer trazas | Auditar = leer un archivo |

Consecuencia práctica: **el comportamiento crítico del asistente no depende de
que haya internet ni de que la API key tenga saldo.**

Los tiempos, medidos y sin redondear a favor:

| Suite | Tests | Tiempo | Qué toca |
|---|---|---|---|
| Dominio y casos de uso | 190 | **1,2 s** | nada — ni red, ni disco, ni framework |
| Grafo de LangGraph | 10 | 5,2 s | importar LangGraph domina el tiempo |
| API con backend simulado | 19 | ~30 s | `TestClient` y `respx` |
| **Total** | **219** | **~38 s** | |

La primera fila es la que importa para el argumento: las reglas que deciden si
algo se ejecuta, se confirma o se aclara se verifican enteras en poco más de un
segundo, sin depender de nadie.

### Lo que el dominio decide sin ayuda de nadie

- **Lo irreversible siempre se confirma.** Completar se revierte reabriendo;
  borrar no se revierte con nada. `ELIMINAR_TAREA` pide un sí explícito aunque
  el modelo reporte confianza 1.0.
- **La ambigüedad se pregunta, no se adivina.** Si "la de la reunión" empata
  entre dos tareas, el asistente enumera las candidatas. Elegir al azar entre
  dos tareas parecidas es exactamente cómo se borra la equivocada.
- **Poca confianza + consecuencias = confirmar.** Si solo lee, sigue de largo:
  molestar al usuario para una lectura es fricción sin contrapartida.
- **El orden de las reglas es parte del contrato** y está fijado con tests
  propios, porque reordenar los `if` cambia el comportamiento sin romper nada más.

---

## Arquitectura

Hexagonal, con la carpeta nombrando el **negocio** y no la tecnología. Alguien
que hace `ls` tiene que saber qué hace el sistema.

```
src/asistente_voz/
├── transcripcion/    audio ─▶ texto
├── comprension/      texto ─▶ intención + entidades      ← acá vive el LLM
├── dialogo/          política, memoria, desambiguación   ← acá vive la decisión
├── tareas/           el mundo exterior (backend Node)
├── locucion/         texto ─▶ audio
├── evaluacion/       WER, accuracy, latencia
└── plataforma/       composition root + FastAPI
```

Cada contexto se parte en `domain / application / infrastructure`, con las
dependencias apuntando **siempre hacia adentro**:

- `domain` — entidades, value objects y puertos. Solo stdlib. Sin I/O, sin reloj,
  sin red. El reloj se **inyecta**: un test que depende de qué día es hoy es un
  test que falla solo, algún día, sin que nadie toque nada.
- `application` — casos de uso que reciben puertos por constructor.
- `infrastructure` — adaptadores: Whisper, Gemini, edge-tts, HTTP, LangGraph.

El examen práctico: **cambiar de proveedor de voz se hace en
[`plataforma/composicion.py`](src/asistente_voz/plataforma/composicion.py) y en
ningún otro archivo.** Si hubiera que tocar algo más, la arquitectura estaría mal.

---

## Por qué cada pieza

| Etapa | Elección | Motivo |
|---|---|---|
| STT | **faster-whisper, local** | Gratis, sin rate limit, el audio no sale de la máquina, y el WER lo medís vos. Usa CTranslate2: mismo modelo sin arrastrar PyTorch. |
| NLU | **Gemini 2.5 Flash** | Tier gratuito real: cualquiera corre el banco sin poner una tarjeta. Salida **estructurada** con Pydantic y **temperatura 0** — esto es clasificación, no escritura creativa. |
| Diálogo | **LangGraph** | Por el *checkpointer*: el estado se persiste por `thread_id`, así el proceso puede reiniciarse entre la pregunta y el "sí". |
| TTS | **edge-tts** | Sin key, y con voz `es-AR` neuronal de verdad, no español neutro de doblaje. |
| Trazas | **LangSmith** | Cada nodo del grafo por separado, con duración, entrada y salida. |
| Métricas | **cálculo local** | Una métrica que solo existe en el dashboard de un proveedor no se puede correr en CI ni reproducir en seis meses. |

### Aclaración honesta sobre "local"

**Whisper corre 100% local.** `edge-tts` **no**: es un servicio en la nube de
Microsoft, gratuito y sin API key, pero va por red — de ahí sus ~1,9 s de
latencia. Conviene no confundirlos.

---

## Correr

```bash
cd voz
uv venv --python 3.14
uv pip install -e ".[dev]"

uv run pytest                                        # 219 tests, sin red ni API key
uv run python scripts/evaluar_comprension.py         # banco: baseline por reglas
uv run python scripts/evaluar_comprension.py --con-gemini
uv run python scripts/evaluar_transcripcion.py       # WER de Whisper
uv run python scripts/evaluar_end_to_end.py          # éxito de TAREA, no solo WER
uv run python scripts/comparar_prompts.py           # A/B/C del initial_prompt
uv run python scripts/demo.py                       # conversar desde la terminal
uv run uvicorn asistente_voz.plataforma.api:app --port 8000
```

### Variables de entorno

| Variable | Para qué | Sin ella |
|---|---|---|
| `GOOGLE_API_KEY` | Gemini ([gratis](https://aistudio.google.com/apikey)) | Degrada al comprensor por reglas y lo dice en `/salud` |
| `BACKEND_URL` | Backend Node | `http://localhost:1111` |
| `MODELO_WHISPER` | `tiny`/`base`/`small`/`medium` | `base` (ver tabla de modelos) |
| `LANGSMITH_TRACING` | Poner en `true` para trazar | Sin trazas |
| `LANGSMITH_API_KEY` | LangSmith ([gratis](https://smith.langchain.com)) | Sin trazas |

**Nada explota por falta de una key.** Sin `GOOGLE_API_KEY` el asistente
funciona con reglas, entiende menos fraseos, y publica la degradación en
`/salud` — porque "anda peor de lo normal" tiene que ser un dato consultable,
no algo que alguien descubre leyendo stdout.

---

## Evaluación

### Comprensión — 40 casos con ground truth

Baseline determinista por reglas, sin red y sin costo:

```
Acierto de intención : 97.5%  (39/40)
Acierto de contenido : 100.0% (39/39)
Acierto de fecha     : 100.0% (39/39)
Latencia mediana     : 0.1 ms
```

**Ese 97,5% hay que leerlo con desconfianza, y el motivo está documentado en el
propio banco:** lo escribió la misma persona que escribió las reglas. Mide los
fraseos que se me ocurrieron a mí, no los que dice la gente. Sirve para detectar
**regresiones** — para eso es válido — y no para afirmar qué tan bien anda el
asistente en la calle.

Un banco honesto se arma con comandos **grabados de usuarios reales**, anotados
por alguien que no escribió el sistema. Está como hallazgo abierto más abajo.

El banco incluye siete casos que **tienen que fallar** — saludos, preguntas
fuera de dominio, "poné música". Un banco donde todo tiene respuesta correcta
esconde el problema real, que es el asistente ejecutando cosas que nadie pidió.

### Transcripción — WER, y el sesgo dialectal

`scripts/evaluar_transcripcion.py` sintetiza las frases con TTS y las transcribe
de vuelta, midiendo WER con desglose de sustituciones, inserciones y borrados.

Mirar los **fallos** —no el promedio— dejó ver tres patrones sistemáticos, todos
con la misma causa: el corpus de español de Whisper está dominado por variantes
peninsular y neutra, donde el imperativo de vos no existe.

| Patrón | Ejemplo medido | WER |
|---|---|---|
| Imperativo voseante → infinitivo | «Anot**á** comprar leche» → «Anot**ar** comprar leche» | 0,33 |
| Artículo fusionado como enclítico | «Completá **la** de la reunión» → «Completa**la** de la reunión» | 0,40 |
| Sheísmo no mapeado | «**Ya** hice lo del informe» → «**Sha**iselo de l'informe» | 0,80 |

El segundo patrón es el mismo fenómeno con gramática: en español no voseante
`complétala` **sí** es una forma válida, así que el modelo aplica su prior. El
tercero es fonético — la voz argentina del sintetizador produce correctamente
el /ʃa/ y Whisper no lo mapea de vuelta.

**No es que Whisper "ande mal". Es que no fue entrenado con esta variante.**

#### La mitigación, medida

El `initial_prompt` de Whisper condiciona el decoder. La clave es que sean
**ejemplos concretos y no una descripción**: «hablá en rioplatense» no le dice
nada al decoder; «Anotá comprar leche. Agregá llamar al dentista.» le da los
tokens exactos. Ver `PROMPT_RIOPLATENSE` en
[`whisper_local.py`](src/asistente_voz/transcripcion/infrastructure/whisper_local.py).

Mismo modelo, mismo banco de 40 casos, misma cadena de síntesis:

| `initial_prompt` | WER (40 casos) | WER (mismos 20) | Frases perfectas (20) |
|---|---|---|---|
| Descripción del dialecto | 0,1699 | 0,2260 | 8/20 |
| Ejemplos concretos de voseo | **0,0963** | **0,1135** | **16/20** |

**Entre 43 % y 50 % menos WER**, y las frases perfectas se **duplicaron**, solo por
cambiar qué se le pone de contexto al decoder. Caso concreto: «Reabrí la de la
reunión» pasó de 0,40 a 0,00.

`scripts/comparar_prompts.py` corre las tres condiciones —sin prompt, con
descripción, con ejemplos— sobre el **mismo audio sintetizado una sola vez**, para
que la diferencia no pueda venir del audio.

#### Qué tamaño de modelo — medido, no supuesto

Mismos 20 casos, mismo prompt de voseo, misma máquina (CPU, int8):

| Modelo | WER | Frases perfectas | Latencia mediana | Tiempo real |
|---|---|---|---|---|
| `tiny` | 0,1973 | 12/20 | **877 ms** | **2,75×** |
| `base` | **0,1071** | 14/20 | 1722 ms | 1,41× |
| `small` | 0,1135 | **16/20** | 6680 ms | 0,34× |

**`base` le gana a `small` en WER corriendo 3,9× más rápido.** El modelo más
grande no es mejor acá, y es el único que no llega a tiempo real: 0,34× significa
que tarda tres veces lo que dura el audio. Para un asistente de voz eso es
inusable, sin importar qué WER tenga.

Por eso el default del composition root es **`base`**. Es la decisión que sale de
la tabla, no de la intuición.

> Salvedad: la latencia de `small` se midió sobre 40 casos y las otras dos sobre
> 20. El WER sí es directamente comparable — son exactamente los mismos 20 casos.

Aun con `base`, 1,7 s solo de transcripción sigue siendo mucho para conversación
fluida. Eso no se arregla afinando: necesita GPU o un servicio de streaming. Está
como hallazgo abierto V-004.

### End-to-end — la métrica que de verdad importa

`scripts/evaluar_end_to_end.py` corre la cadena completa (audio → transcripción →
comprensión) y compara contra el ground truth. Porque **el WER mide palabras y el
usuario no pide palabras: pide que se complete una tarea.**

```
WER medio                   : 0.0963
Éxito de intención          : 92.5%  (37/40)
Éxito de contenido          : 94.6%  (35/37)
Errores de STT absorbidos   : 5
Brecha éxito−(1−WER)        : +0.021
```

Los dos hallazgos que solo aparecen midiendo así:

**La cadena absorbe errores de transcripción.** Cinco casos con WER de hasta 0,50
terminaron en la tarea correcta: el detector de verbos encuentra «eliminá» como
subcadena de «eliminala», y el emparejador da con la tarea igual.

**Y al revés — el error que el WER no ve.** «Acordate de pagar el alquiler» se
transcribió **perfecto**, WER 0,00, y la tarea igual falló: el baseline por reglas
no tiene «acordate» entre sus disparadores. Si solo se miraba el WER, ese caso
decía «perfecto».

> **El WER sirve para elegir modelo de STT. La tasa de éxito de tarea sirve para
> decidir si el producto está listo.** Son métricas distintas y hay que reportar
> las dos.

**Recordatorio en todos los casos: el audio es sintético.** Sin ruido de fondo, sin
acento variable, con articulación perfecta. Es un piso optimista, y con habla real
el sesgo dialectal probablemente sea *mayor*, no menor.

---

## Hallazgos abiertos

Documentados y **no arreglados**, con el motivo. Mismo criterio que ya usa el
repo principal.

**V-001 — Sobre de respuesta inconsistente en el backend.**
`GET /tasks` devuelve `{success, data, pageInfo}`; `POST` y `PATCH` devuelven la
tarea cruda sin sobre; `DELETE` devuelve `{success, data:{id}}`. El adaptador lo
absorbe en `_a_tarea` en vez de romperse. No se arregla porque cambiar el
contrato rompería al frontend React, y eso necesita una migración coordinada.

**V-002 — El banco de comprensión es circular.**
Mismo autor para las reglas y para los casos. Además, el baseline se ajustó
mirando estos fallos y el LLM no, así que la comparación le queda a favor de las
reglas. Se arregla con comandos grabados de usuarios reales, anotados por un
tercero.

**V-003 — El WER se mide sobre audio sintético.**
Piso optimista, ya explicado. Se arregla grabando a varias personas en
condiciones reales.

**V-004 — Sin streaming de audio.**
Ni el reconocimiento ni la síntesis son incrementales: el usuario espera a que
termine cada etapa. Para producción con volumen hace falta STT por streaming
(Deepgram) y TTS por fragmentos (ElevenLabs, Azure), más manejo de *barge-in*
para que el usuario pueda interrumpir. Los puertos ya están: es cambiar
adaptadores en el composition root.

**V-005 — Las conversaciones de la API viven en memoria del proceso.**
`plataforma/api.py` guarda los hilos en un diccionario. Con más de una instancia,
un pedido que caiga en otro proceso no encuentra su contexto. El
[grafo de LangGraph](src/asistente_voz/dialogo/infrastructure/grafo.py) ya
resuelve esto con checkpointer sobre SQLite; falta cablearlo en la API.

---

## Bugs que encontraron los tests

Vale más que la lista de features, porque muestra qué clase de errores atrapa
este diseño.

1. **`"está bien"` no se reconocía como afirmación.** La palabra `bien` estaba en
   la lista de muletillas a descartar — justo la que carga el significado.

2. **`RECHAZAR` quedaba como confirmación pendiente.** La invariante de
   `EstadoConversacion.con_pendiente` —que solo acepta decisiones que esperan
   respuesta— cachó un error de la capa de aplicación. Sin esa validación, el
   siguiente "dale" del usuario habría ejecutado un fantasma.

3. **Ruteo del grafo decidiendo con datos del turno anterior.** Solo aparece
   **con** checkpointing: el estado persiste entre invocaciones, así que `mensaje`
   llegaba al turno siguiente con el valor viejo y el ruteo lo miraba. Se arregló
   limpiando los campos de trabajo al arrancar cada turno y ruteando por un campo
   explícito.

4. **El backend caído tiraba un 500 con stack trace.** Un asistente de voz que
   falla tiene que fallar **hablando**.

5. **`from __future__ import annotations` rompía las dependencias de FastAPI.**
   Con anotaciones diferidas, FastAPI resuelve las firmas contra el namespace del
   módulo; los handlers son closures de `crear_api`, así que no encontraba
   `Depends(extraer_token)` y trataba `token` como query param. El síntoma —un 422
   pidiendo `token` en la URL— no se parece en nada a la causa.
