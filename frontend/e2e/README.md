# Tests E2E — cómo correrlos y por qué están armados así

## Correrlos

```bash
cd frontend
npm run test:e2e            # headless
npm run test:e2e:headed     # con navegador visible
npx playwright test --debug # paso a paso
```

Playwright levanta solo dos servidores:

| Servidor | Puerto | Qué es |
|---|---|---|
| API | 4700 | El backend **real** (`backend/src/index.js`) contra una MongoDB efímera en memoria |
| SPA | 4701 | El dev server de Vite, apuntado al API de arriba |

No hace falta tener MongoDB instalado ni un `.env`: `backend/scripts/start-e2e-server.mjs` levanta `mongodb-memory-server` y le pasa la URI al backend. Cada corrida arranca con una base vacía.

**Primera vez:** `npx playwright install chromium`.

## Por qué el audio está mockeado con un stub y no con un WAV

Esta es la parte que más se malinterpreta, así que va explícito.

El `playwright.config.js` sí pasa los flags de audio falso:

```
--use-fake-ui-for-media-stream
--use-fake-device-for-media-stream
--use-file-for-fake-audio-capture=e2e/fixtures/comando.wav
```

Y `fixtures/comando.wav` existe: PCM 16 bits, mono, 16 kHz, un segundo. Pero **esos flags no alcanzan para que estos tests sean deterministas**, por dos razones concretas:

1. **La app nunca llama a `getUserMedia`.** Auditado en la Fase 0 y reconfirmado en la Fase 3: no hay `getUserMedia`, `MediaRecorder`, `MediaStream` ni `AudioContext` en todo `frontend/src`. La captura la maneja internamente la Web Speech API. Los flags de audio falso alimentan un camino que este código no usa.

2. **Chromium headless no transcribe.** La Web Speech API de Chromium delega en un servicio de reconocimiento de Google que no viene habilitado en las builds que descarga Playwright. Aunque el audio entrara, `onresult` no se dispararía nunca.

Por eso el determinismo lo da `installFakeRecognition()`, que instala un `SpeechRecognition` falso con `addInitScript` **antes** de que cargue la app, y expone `window.__dictar(texto)` para emitir una transcripción concreta.

Los flags y el WAV se dejan igual: documentan la intención, y si en el futuro la app pasa a capturar audio propio o se corre contra un navegador con reconocimiento real, ya está el andamiaje.

**Lo que esto NO prueba:** que el reconocimiento real funcione. Se prueba todo lo que ocurre **desde** que hay una transcripción: normalización, alta, persistencia, render y manejo de errores. La calidad del reconocimiento depende del navegador y del proveedor, y está fuera del alcance del repo (ver F2-004).

## Tests que documentaban hallazgos abiertos

Varios tests llevaban `[F1-0XX abierto]` en el nombre. **No eran tests que estuvieran mal:** fijaban el comportamiento de un hallazgo Medio que se decidió no corregir durante la auditoría, para que el día que alguien lo arreglara la suite fallara y lo obligara a actualizarlos a conciencia.

Eso ya pasó. Hoy ninguno queda abierto en este directorio: los tests dicen `[F1-0XX corregido]` y afirman la corrección.

| Test | Hallazgo | Qué afirma ahora |
|---|---|---|
| permiso de micrófono denegado | F1-020 | La pantalla explica que falta el permiso y cómo habilitarlo |
| fallo de captura / error de red | F1-020 | Se avisa qué falló y la app sigue usable a mano |
| botón sin soporte | F1-020 | El micrófono queda deshabilitado y se dice por qué |
| POST fallido tras dictar | F1-019 | Se avisa, el texto no se pierde y hay reintento |

La regla de fondo no cambia: **si un test falla, se arregla el código o se corrige el test a conciencia.**

Regla de la Fase 4, que no se negocia: **si un test falla, se arregla el código o se corrige el test. Nunca se borra, se comenta ni se le pone `.skip`.**

## Estructura

```
e2e/
├── README.md
├── fixtures/
│   ├── comando.wav      # audio sintético (ver arriba)
│   └── voice.js         # stub de SpeechRecognition + helper de sesión
├── voz.spec.js          # dictado, errores de reconocimiento, pérdida de red
└── tareas.spec.js       # CRUD, aislamiento entre usuarios, borrado masivo
```
