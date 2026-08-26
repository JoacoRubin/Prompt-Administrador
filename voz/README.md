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
| Comprensor de Gemini (mockeado) | 9 | ~15 s | construir el cliente una vez (ver V-008) |
| Grafo de LangGraph | 10 | 5,2 s | importar LangGraph domina el tiempo |
| API con backend simulado | 20 | ~30 s | `TestClient` y `respx` |
| **Rápida (por defecto)** | **229** | **~50 s** | |
| Integración (`-m integracion`) | 22 | ~45 s | Express, Mongo, JWT, Whisper y audio **reales** |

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

## Qué está verificado corriendo, y qué no

La distinción importa: "escrito y testeado" no es lo mismo que "lo vi funcionar".

| Pieza | Estado |
|---|---|
| STT con Whisper local | ✅ 100 transcripciones reales, WER medido |
| TTS con edge-tts | ✅ MP3 real ([muestra](docs/muestra-voz-es-AR.mp3)) |
| Comprensor por reglas | ✅ 40 casos del banco |
| Emparejador, política, memoria | ✅ 190 tests + demo |
| Grafo y checkpointer | ✅ persiste entre invocaciones, aísla hilos |
| API sobre el backend Node | ✅ **22 tests de integración**, sin dobles |
| Endpoint de audio | ✅ MP3 real → Whisper → Mongo |
| Frontend | ✅ 195 tests, los dos motores seleccionables |
| **Comprensor con Gemini** | ✅ 40 llamadas reales contra `gemini-flash-lite-latest`, comparado contra el baseline |
| **Integración con LangSmith** | ✅ dataset subido, dos experimentos corridos con evaluadores propios |
| Streaming y barge-in | ❌ no implementado (V-004) |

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

# Integración contra el backend Node REAL (Express + Mongo + JWT, sin dobles).
# Levanta el backend, corre la suite y apaga todo.
uv run python scripts/probar_integracion.py
```

### Variables de entorno

Se cargan desde un archivo `.env` en la raíz de `voz/` (junto a `pyproject.toml`),
vía `python-dotenv`. Una variable ya exportada en el shell no se pisa con lo que
diga el archivo.

| Variable | Para qué | Sin ella |
|---|---|---|
| `GOOGLE_API_KEY` | Gemini ([gratis](https://aistudio.google.com/apikey)) | Degrada al comprensor por reglas y lo dice en `/salud` |
| `BACKEND_URL` | Backend Node | `http://localhost:1111` |
| `MODELO_WHISPER` | `tiny`/`base`/`small`/`medium` | `base` (ver tabla de modelos) |
| `LANGSMITH_TRACING` | Poner en `true` para trazar | Sin trazas |
| `LANGSMITH_API_KEY` | LangSmith ([gratis](https://smith.langchain.com), Settings → API Keys, empieza con `lsv2_`) | Sin trazas |

**Nada explota por falta de una key.** Sin `GOOGLE_API_KEY` el asistente
funciona con reglas, entiende menos fraseos, y publica la degradación en
`/salud` — porque "anda peor de lo normal" tiene que ser un dato consultable,
no algo que alguien descubre leyendo stdout.

#### Lo que se descubrió al prender la key por primera vez, no leyendo documentación

**El `.env` no se cargaba solo.** `python-dotenv` estaba instalado como
dependencia transitiva de LangChain, pero nada llamaba a `load_dotenv()`. El
archivo podía tener la key perfecta y el proceso seguía sin verla. Se agregó
como dependencia explícita y se carga en `Configuracion.desde_entorno()` y en
cada script que necesita una key por su cuenta.

**`gemini-2.5-flash` está retirado para cuentas nuevas.** Da 404, y el propio
mensaje de error de Google recomienda `gemini-3.6-flash`. El default del
composition root refleja lo que responde la API hoy, verificado a mano, no lo
que dice un tutorial.

**`gemini-3.6-flash` tiene 20 llamadas gratis POR DÍA — no por minuto.** Un
banco de 40 casos la agota a mitad de camino. El default terminó en
`gemini-flash-lite-latest`, con cuota de 15 llamadas **por minuto** (bastante
más uso real) y con retry automático de LangChain ante un 429 pasajero.

**Un `except Exception` sin loguear casi arruina la medición.** El comprensor
de Gemini degrada a `DESCONOCIDA` ante cualquier falla del proveedor, que es el
comportamiento correcto — pero lo hacía en silencio total. La primera corrida
real dio "15% de acierto" y parecía que Gemini entendía mal el español
rioplatense. Era un 404 de modelo retirado, tragado en las 40 llamadas del
banco. Se agregó un `logging.warning` con el tipo y el mensaje del error: la
degradación de cara al usuario no cambia, pero ahora se puede distinguir "el
modelo se equivocó" de "la integración está rota" sin adivinar.

`gemini-3.6-flash` además ignora `temperature` —muestreo fijo propio, avisa por
warning—, así que cambiar de modelo no le restó determinismo a nada: ya no lo
había.

---

## Evaluación

### Comprensión — 40 casos con ground truth, reglas contra Gemini real

Tres corridas hasta llegar a un número confiable, y las tres enseñan algo
distinto. Se documentan en orden en vez de mostrar solo la última, porque el
camino es tan parte del hallazgo como el resultado.

**Corrida 1 — script directo, secuencial.**

```
                     reglas      gemini:gemini-flash-lite-latest
Intención            97.5%       95.0%   (38/40)
Contenido            100.0%      92.1%   (35/38)
Latencia mediana     0.0 ms      1358.7 ms
```

**Corrida 2 — mismo banco subido a LangSmith, `max_concurrency=4`.**

```
                    reglas    gemini
Intención           97.5%     82.5%   ← cae fuerte
```

El acierto de Gemini se desplomó de 95,0% a 82,5%, y **no es que el modelo
haya empeorado: es la concurrencia.** `evaluate()` corría cuatro llamadas en
paralelo contra el límite de 15 por minuto del tier gratuito. Eso disparó el
429 seis veces distintas en un solo banco de 40 casos, cada una con 45 a 51
segundos de espera, y cada 429 degrada a `DESCONOCIDA`. El script quedó
corregido: reglas corre con `max_concurrency=8` (no toca red, no hay cuota que
romper) y Gemini con `max_concurrency=1`.

**Corrida 3 — LangSmith, ya corregido, secuencial.**

```
                    reglas    gemini
Intención           97.5%     97.5%   ← empatan
Contenido           100.0%    94.9%   (37/39)
No ejecuta de más   100.0%    100.0%
```

**Sin la concurrencia rompiendo todo, Gemini empata a las reglas en
intención** (39/40 los dos) y se queda apenas atrás en contenido. Esta es la
comparación justa, y la que vale para juzgar al modelo — las corridas 1 y 2
miden, en distinta proporción, la infraestructura de cuotas del tier gratuito,
no la calidad de la comprensión.

**La diferencia entre la corrida 1 y la 3 (95,0% vs 97,5%) es varianza
real entre corridas del mismo banco**, no otro efecto de cuota: la 1 fue
secuencial y sin rate-limits registrados. Con `temperature=0` como único
control de determinismo —y ya documentado que no todos los modelos de esta
familia lo respetan— un par de puntos de variación entre corridas es lo
esperable, y es otra razón más para no reportar una sola corrida como verdad.

Ninguna de estas fallas invalida la arquitectura: al contrario, la confirma. El
baseline por reglas existe justo para esto — sin él, "usé Gemini" hubiera
quedado como un acto de fe en vez de una medición, y sin la comparación entre
corridas, la contaminación por cuota hubiera pasado por una limitación real
del modelo.

Antes de estos tres resultados, otras dos cosas fallaron y quedaron
documentadas arriba: `gemini-2.5-flash` estaba retirado (404) y
`gemini-3.6-flash` se agotó a los 20 pedidos diarios a mitad del banco.

### El mismo experimento en LangSmith

`scripts/evaluar_en_langsmith.py --con-gemini` sube el banco como dataset
versionado en LangSmith y corre reglas y Gemini como dos experimentos
comparables, con los evaluadores de
[`evaluacion/infrastructure/langsmith.py`](src/asistente_voz/evaluacion/infrastructure/langsmith.py)
—los mismos criterios que el cálculo local, para que "acertar" no signifique
dos cosas distintas según dónde se mire. Las corridas 2 y 3 de arriba son
exactamente esto.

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

`scripts/comparar_prompts.py` corre tres condiciones sobre el **mismo audio**,
sintetizado una sola vez para que la diferencia no pueda venir del audio:

| Condición | `initial_prompt` | WER | Perfectas | Δ vs A |
|---|---|---|---|---|
| **A** | ninguno | 0,2168 | 4/12 | — |
| **B** | «comandos en español rioplatense» | 0,2168 | 4/12 | **±0,0000** |
| **C** | «Anotá comprar leche. Agregá llamar al dentista…» | **0,0779** | **8/12** | **−64 %** |

**La condición B da EXACTAMENTE lo mismo que no poner nada.** Cero diferencia
hasta el cuarto decimal, mismas frases perfectas. Describirle el dialecto al
decoder no hace absolutamente nada.

Esa fila es el grupo de control, y es lo que convierte esto en un experimento en
vez de una corazonada: separa «el prompt ayuda» de «los EJEMPLOS ayudan». Sin
ella, C podría atribuirse a haber mencionado el dialecto. Con ella queda claro
que **lo único que mueve el decoder son los tokens**.

Sobre el banco completo de 40 casos con `small`, el mismo cambio llevó el WER de
0,1699 a 0,0963 (−43 %) y las frases perfectas de 8/20 a 16/20. Caso concreto:
«Reabrí la de la reunión» pasó de 0,40 a 0,00.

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

**V-005 — CERRADO.** Las conversaciones de la API vivían en un diccionario del
proceso. Ahora la API corre sobre el
[grafo de LangGraph](src/asistente_voz/dialogo/infrastructure/grafo.py) con
`AsyncSqliteSaver`: el estado se persiste por `thread_id`, así que el "sí" del
usuario encuentra su pregunta aunque el proceso se haya reiniciado. SQLite
alcanza para una instancia con varios workers sobre el mismo disco; para varias
máquinas se cambia por `AsyncPostgresSaver`, que cumple la misma interfaz.

**V-006 — El arranque de E2E no levanta el límite de invitados.**
`backend/scripts/start-e2e-server.mjs` sube `AUTH_RATE_LIMIT_MAX` y
`TASK_WRITE_RATE_LIMIT_MAX` a 100000 pero se olvida de `GUEST_RATE_LIMIT_MAX`,
que por defecto son 10 por hora. No rompe la suite Playwright del repo porque
esa usa registro y login; sí rompe cualquier suite que ejercite el flujo de
INVITADO, que es el "probá sin registrarte" de la app. Se descubrió al correr la
suite de integración, que se autobloqueó en el caso 10.
`scripts/probar_integracion.py` levanta el tercer límite; el script del backend
sigue sin tocarse porque el arreglo es de ese repo, no de este servicio.

**V-007 — Hay dos orquestadores del mismo turno.**
`dialogo/application/atender_turno.py` y `dialogo/infrastructure/grafo.py` hacen
lo mismo por caminos distintos. Hay tests que fijan su equivalencia, pero es
duplicación real: la API usa el grafo, el demo usa el caso de uso. Converge
moviendo la instrumentación de latencia al grafo y borrando el caso de uso, o
dejando el caso de uso como el único cuerpo y el grafo como un envoltorio de un
solo nodo — lo segundo pierde el trazado por etapa, que es la razón de tener grafo.

**V-008 — CERRADO. Un `.env` con keys reales volvía lenta la suite rápida.**
`Configuracion.desde_entorno()` llama a `load_dotenv()`, que vuelca
`LANGSMITH_TRACING` y `LANGSMITH_API_KEY` a `os.environ` — y esas variables
quedaban puestas para el resto del proceso de pytest, contaminando tests
posteriores que ni tocan LangSmith. Con una key de LangSmith real puesta, cada
construcción de `GeminiComprensor` en `test_gemini_comprensor.py` pasó de
instantánea a costar ~3 segundos por el trazado automático de LangChain, sin
que ningún test lo pidiera. Un `.env` con las keys de un developer que avanzó
el proyecto no debería poder volver lenta ni dependiente de la red a una parte
de la suite que se anuncia como "sin red". Se agregó
[`tests/conftest.py`](tests/conftest.py): una fixture `autouse` limpia esas
variables antes de cada test y las restaura después, así que ningún archivo
puede contaminar al que corre a continuación.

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
