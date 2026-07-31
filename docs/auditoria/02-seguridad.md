# Fase 2 — Auditoría de seguridad

Fecha de corte: **2026-07-30**
Rama revisada: **`auditoria`**
Estado al cierre del documento: **hallazgos documentados; no se aplicaron cambios de código en esta consolidación**.

## Resumen ejecutivo

Se consolidaron **17 hallazgos** sin duplicar causas:

| Severidad | Cantidad | IDs |
|---|---:|---|
| Crítico | 1 | F2-001 |
| Alto | 3 | F2-002 a F2-004 |
| Medio | 9 | F2-005 a F2-013 |
| Bajo | 4 | F2-014 a F2-017 |

El riesgo inmediato más grave es **toma de cuenta anónima durante el reset de contraseña mediante NoSQL injection**. No alcanza con decir que “hay un sanitizador”: está montado antes del parser JSON, no ve el body y, además, su recorrido conserva claves como `$ne`. También son Altos un DoS confirmado en la versión instalada de `express-rate-limit`, la escritura ilimitada de tareas y la falta de gobernanza sobre el procesamiento de voz que el navegador puede delegar a terceros.

No se encontraron IDOR en las rutas actuales de tareas, mass assignment, roles escalables, uploads de audio, WebSocket/SSE ni secretos reales versionados. Esas verificaciones negativas no compensan los hallazgos anteriores.

## Metodología y límites

### Alcance revisado

- Rutas, controladores, middleware, modelos y configuración del backend Express/Mongoose.
- Autenticación JWT, recuperación y verificación de cuenta.
- Persistencia y autorización de tareas.
- Cliente React, almacenamiento del token y flujo de `SpeechRecognition`.
- CORS, headers, logging y plantillas HTML de correo.
- Los dos `package-lock.json`, resultados reales de `npm audit` y reachability estática de advisories.
- Secretos en los **52 archivos trackeados** y los **11 commits alcanzables** por `git rev-list --all`.

### Técnicas

- Revisión estática archivo por archivo y cruce de cada entrada controlada por usuario con su uso en MongoDB, logs, HTML y autenticación.
- Revisión de composición del middleware, no solamente de su existencia.
- Revisión de ownership en todas las queries con ID.
- Búsqueda de nombres de secretos, claves de proveedor, `.env`, certificados, claves privadas, bundles generados y artefactos históricos.
- Auditoría de lockfiles con dependencias de producción y árbol total; clasificación posterior por alcanzabilidad desde el código.
- Consultas no destructivas de headers, HTTPS y CORS contra los despliegues públicos documentados: `https://prompt-administrador-1.onrender.com` y `https://prompt-administrador.vercel.app`.
- Contraste del advisory alcanzable con [GHSA-46wh-pxpv-q5gq](https://github.com/advisories/GHSA-46wh-pxpv-q5gq) y del comportamiento posible de voz con la [especificación Web Speech API](https://webaudio.github.io/web-speech-api/) y [MDN `SpeechRecognition`](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition).

### Límites y honestidad de verificación

- **No se atacó producción** y los `curl` ofensivos de este documento **no fueron ejecutados**. Deben correrse únicamente contra staging aislado y cuentas descartables.
- Las URLs productivas sí están documentadas en `README.md:41-42` y se consultaron con requests de headers/CORS no destructivas. No hubo acceso a dashboards de Vercel/Render, topología interna de `X-Forwarded-For`, Atlas, backups, DPA del proveedor de voz ni política organizacional de retención. Los headers `Server: cloudflare`, `CF-RAY` y `x-render-origin-server: Render` confirman capas públicas, pero no demuestran la cantidad ni semántica interna de hops. No se afirma cifrado físico de Atlas, región del STT ni borrado de backups.
- El repo no elige un proveedor de STT: el reconocimiento queda delegado al user agent. El proveedor, la región y la retención reales dependen del navegador/plataforma.
- La búsqueda histórica cubre commits y referencias Git alcanzables localmente. No cubre forks, clones, ramas remotas no descargadas, reflogs o commits colgantes ya podados.
- Los conteos de `npm audit` son una foto al **2026-07-30** y pueden cambiar aunque el lockfile no cambie.
- No se ejecutaron builds, tests ni instalaciones para redactar este documento.

## Hallazgos

| ID | Archivo:línea | Severidad | Qué pasa | Impacto | Fix propuesto |
|---|---|---|---|---|---|
| **F2-001** | `backend/src/index.js:43-59`<br>`backend/src/middleware/security.js:10-37`<br>`backend/src/controllers/authController.js:247-268` | **Crítico** | `mongoSanitization` se monta antes de `express.json`, por lo que `req.body` todavía no existe. Aun montado después, `sanitizeValue` modifica valores string pero copia las claves de objetos sin rechazar `$` o `.`. `resetPassword` acepta `token` sin exigir que sea string y lo inserta directamente en `{ resetPasswordToken: token }`. | Un anónimo puede iniciar un reset para una cuenta conocida y enviar `{"token":{"$ne":null}}`. La query puede seleccionar una cuenta con token de reset vigente y cambiarle la contraseña sin conocer el token: **toma de cuenta**. | Fix inmediato independiente de `sanitizeFilter`: exigir `token` string hexadecimal de 64 caracteres y `newPassword` string con límites; parsear antes de inspeccionar el body; rechazar recursivamente claves Mongo peligrosas sin mutar `$` o `.` legítimos dentro de strings; agregar regresión específica. `sanitizeFilter` sólo puede sumarse como defensa adicional **después** de actualizar Mongoose a una versión corregida para su advisory. **No** limitarse a mover el sanitizador actual: corrompería texto válido de tareas. |
| **F2-002** | `backend/package.json:19`<br>`backend/package-lock.json:375-382`<br>`backend/src/middleware/limiter.js:1-10`<br>`backend/src/index.js:81` | **Alto** | Está fijado `express-rate-limit@8.2.1`, afectado por GHSA-46wh-pxpv-q5gq. Con red dual-stack, IPv4 mapeadas a IPv6 colapsan al mismo bucket `::/56` del key generator por defecto. | Un cliente puede consumir las 15 solicitudes y provocar 429 para todos los clientes IPv4 de `/auth`. Es **DoS**, no bypass del límite de fuerza bruta. | Subir como mínimo a `8.2.2` —preferentemente una versión mantenida posterior—, regenerar lockfile y probar IP IPv4, IPv4-mapped e IPv6 detrás de los dos proxies configurados. |
| **F2-003** | `backend/src/index.js:81-82`<br>`backend/src/routes/taskRouter.js:11-15`<br>`backend/src/controllers/taskController.js:39-50`<br>`backend/src/models/tasks.model.js:5-15` | **Alto** | El limiter sólo cubre `/auth`. Cualquier usuario registrable puede hacer `POST /tasks` sin límite de frecuencia ni cuota por usuario. El parser limita cada body a 10 KiB, pero el schema no limita cantidad de tareas ni longitud de `text`. | Crecimiento ilimitado de Atlas, índices, backups y operaciones de I/O; aumento de costo y degradación/agotamiento de almacenamiento por un usuario de privilegio mínimo. | Agregar limiter de escritura **después** de auth, con clave por `userId` firmado y respaldo defensivo por IP. Definir además cuota de almacenamiento/cantidad por usuario, respuesta 429/413 consistente y métricas. El valor exacto de cuota requiere decisión de producto/infra. |
| **F2-004** | `frontend/src/hooks/useSpeechRecognition.js:4-30`<br>`frontend/src/pages/Home.jsx:13-31` | **Alto** | Se usa `SpeechRecognition`/`webkitSpeechRecognition` con procesamiento elegido por el navegador; no se fuerza `processLocally`, no se identifica proveedor, región, DPA, retención ni se muestra aviso previo específico. La especificación permite reconocimiento local o server-side y navegadores como Chrome pueden enviar audio a un servicio remoto. | Dictado de un ERP puede contener PII o datos comerciales enviados a un tercero no gobernado. No hay evidencia de que esta app almacene audio, pero tampoco puede garantizar dónde procesa o retiene el navegador. Riesgo contractual/regulatorio y de confidencialidad. | **Requiere decisión** entre: local-only con fallback explícito; STT server-side gobernado con contrato/región/retención; o consentimiento informado que identifique la dependencia del navegador. No imponer una arquitectura incompatible desde código sin esa decisión. |
| **F2-005** | `backend/src/index.js:81`<br>`backend/src/middleware/limiter.js:1-10` | **Medio** | El limiter de auth usa el `MemoryStore` por defecto y un único bucket para registro, login, verify, forgot y reset. Se pierde al reiniciar y no se comparte entre instancias. | Límites inconsistentes en horizontal; reinicios restauran intentos; una ruta puede consumir el presupuesto de otra y bloquear login legítimo. | Store distribuido con TTL y claves/rangos distintos por operación: login, registro y recuperación. Mantener métricas y fallar de forma definida si el store no responde. |
| **F2-006** | `backend/src/controllers/authController.js:126-131,247-295`<br>`backend/src/routes/authRouter.js:6-10`<br>`frontend/src/utils/auth.js:12-16` | **Medio** | El JWT dura una hora. Logout sólo borra `localStorage`; no existe endpoint ni estado de revocación. Cambiar la contraseña tampoco invalida tokens emitidos. | Un token robado conserva acceso hasta expirar aunque el usuario cierre sesión o recupere la cuenta. | Token versionado o `passwordChangedAt` validado en cada request; revocar sesiones al reset. Alternativa: access token corto + refresh rotatorio/denylist. El cambio completo de sesión requiere compatibilidad coordinada con el cliente. |
| **F2-007** | `frontend/src/pages/AuthPage.jsx:47-66`<br>`frontend/src/utils/auth.js:4-25`<br>`frontend/vercel.json:8-24` | **Medio** | JWT y datos de usuario se guardan en `localStorage`; la SPA no configura CSP. React escapa el contenido actual y no hay `dangerouslySetInnerHTML`, por lo que no se encontró un sink XSS explotable hoy. | Una XSS futura, extensión comprometida o dependencia con ejecución en el origen podría extraer el token. Es un multiplicador de impacto, no evidencia de explotación directa actual. | Preferir sesión en cookie `HttpOnly; Secure; SameSite` con protección CSRF, o access token corto en memoria. En cualquier alternativa, desplegar CSP estricta en el **frontend**, no solamente en respuestas del API. |
| **F2-008** | `backend/src/controllers/authController.js:21-29,97-124,152-198` | **Medio** | Registro diferencia usuario existente con 409. Login usa el mismo texto pero salta `bcrypt.compare` si no existe. Forgot responde igual, aunque sólo para existentes genera/guarda token y envía email. | Enumeración de cuentas por status en registro y por timing en login/forgot; facilita password spraying, phishing y preparación de F2-001. | Contrato uniforme cuando corresponda, dummy password hash en login y recuperación desacoplada/asíncrona con tiempos menos distinguibles. Conservar observabilidad interna sin filtrar existencia. |
| **F2-009** | `backend/src/controllers/authController.js:31-44,172-179,219-232`<br>`backend/src/models/auth.model.js:23-38` | **Medio** | Los tokens de verificación y reset se almacenan en claro. `verificationToken` no tiene expiración implementada aunque el email promete 24 horas. | Lectura de DB, backup o log con esos valores permite usar links vigentes; una verificación puede quedar válida indefinidamente hasta consumirse. | Persistir sólo SHA-256/HMAC del token, comparar digest, agregar expiración de verificación, uso único y borrado atómico. |
| **F2-010** | `backend/src/controllers/authController.js:106-115`<br>`backend/src/models/auth.model.js:31-38` | **Medio** | La comprobación `isVerified` está comentada. Una cuenta puede iniciar sesión y usar tareas sin demostrar control del email. | Abuso con emails ajenos, cuentas desechables y ocupación de identidad; la verificación actual es informativa. | Activar enforcement para altas nuevas y migrar cuentas históricas con ventana/reenvío. Habilitarlo sin migración puede bloquear usuarios existentes: **requiere decisión**. |
| **F2-011** | `backend/src/controllers/authController.js:44-56`<br>`backend/src/templates/email.js:3-78,81-175`<br>`backend/src/middleware/logger.js:52-62` | **Medio** | `username` se concatena sin escape en emails; URL y User-Agent controlables se interpolan sin encoding contextual en alertas HTML de error. | Inyección de markup, manipulación visual/phishing y, según sanitización del cliente de correo, contenido activo en el buzón del usuario o administrador. | Helper central de escape HTML para nodos de texto y atributos; construir URLs con `URL`; nunca insertar cabeceras/URL crudas en HTML. Preferir plantillas auto-escaped y tests con payloads de marcador. |
| **F2-012** | `backend/src/middleware/logger.js:20-50`<br>`backend/src/controllers/authController.js:188-190`<br>`backend/src/routes/authRouter.js:8` | **Medio** | El log diario guarda URL completa —incluido `verificationToken` en la ruta GET—, IP, referrer y User-Agent. Se separa por fecha, pero no hay redacción, retención, límite de tamaño, compresión ni eliminación. Además se imprime el email de recuperación en stdout y se loguean objetos de error completos. | Tokens de verificación y PII se replican en disco, backups/log drains y correos de alerta; aumenta el radio de exposición y dificulta cumplir borrado/retención. | Log estructurado con allowlist; registrar plantilla de ruta, no `originalUrl`; redacción de tokens/emails; permisos, rotación por tamaño y TTL; eliminar stdout con email. No registrar body, Authorization ni transcripciones. |
| **F2-013** | `frontend/src/hooks/useSpeechRecognition.js:20-30`<br>`frontend/src/pages/Home.jsx:13-20`<br>`backend/src/models/tasks.model.js:5-15` | **Medio** | La transcripción final se convierte en `Task.text` y queda sin TTL ni política de retención. Hay borrado individual de tareas, pero no borrado de cuenta, política de backups ni cifrado de campo verificable desde el repo. | Texto dictado con PII puede persistir indefinidamente y sobrevivir en backups. El repo no permite confirmar cifrado del volumen de Atlas ni cumplimiento de solicitudes de borrado. | Definir propósito/plazo, borrado de cuenta y propagación a backups; permitir exportar/borrar; evaluar TTL o archivado y cifrado de campo según amenaza. **Requiere decisión** de producto/legal/infra. |
| **F2-014** | `backend/src/middleware/auth.js:15-23`<br>`backend/src/controllers/authController.js:126-131`<br>`backend/src/config/env.js:29-48` | **Bajo** | `jwt.verify` no fija `algorithms`, issuer ni audience y contiene fallback `"secret_key"`. El arranque normal llama `validateEnv`, por lo que ese fallback no es alcanzable desde el composition root sin `JWT_SECRET`; la firma actual sí expira en una hora. | Hardening incompleto y riesgo de configuración divergente si el middleware se reutiliza fuera del arranque validado. No se demostró bypass algorítmico. | Eliminar fallback, usar `config.jwtSecret`, fijar `algorithms: ["HS256"]`, issuer/audience y validar claims mínimos. |
| **F2-015** | `backend/src/index.js:49-55`<br>`backend/src/config/env.js:57-63` | **Bajo** | Los orígenes `localhost:5173` y `127.0.0.1:5173` se permiten también en producción. No hay `*` combinado con credentials; un origen ajeno no recibe ACAO. Hoy el bearer está en `localStorage`, así que `credentials: true` no lo adjunta automáticamente. | Amplía innecesariamente los orígenes confiables y se vuelve más serio si en el futuro se migra a cookies. | Allowlist por ambiente: localhost sólo en desarrollo y orígenes de producción exactos, normalizados y validados al arrancar. |
| **F2-016** | `.gitignore:1`<br>`backend/.gitignore:1-3`<br>`frontend/.gitignore:10-16` | **Bajo** | El root ignora sólo `node_modules`; backend ignora `.env` exacto pero no `.env.local`, `.env.production` ni material `*.pem`, `*.key`, `*.p12`, etc. Frontend sí cubre variantes `.env`, pero no claves/certificados. | Facilita una filtración accidental futura. No se encontró una filtración actual ni histórica alcanzable. | Patrones globales para `.env*` con allowlist de `.env.example`, claves/certificados y credenciales; secret scanning/pre-commit y protección del proveedor Git. |
| **F2-017** | `backend/package.json:18,26`<br>`backend/package-lock.json:366-373,1362-1369`<br>`backend/src/middleware/security.js:3-4` | **Bajo** | `express-mongo-sanitize` está declarado pero no se usa; `xss-clean` tampoco se importa y el propio lockfile lo marca deprecated. La protección real es el sanitizador custom defectuoso de F2-001. | Dependencias sin beneficio, superficie de supply chain y falsa sensación de seguridad. | Remover paquetes sin uso tras comprobar compatibilidad y basar seguridad en contratos/validadores explícitos. Un paquete declarado no corrige F2-001 si no se monta bien. |

## Cómo verificar cada hallazgo

Los ejemplos usan valores ficticios. **Nunca reemplazar placeholders con credenciales o datos reales en un ticket, terminal grabada o log compartido.**

### F2-001 — NoSQL injection en reset

**Estado:** **NO EJECUTADO; ofensivo; sólo staging aislado y cuenta descartable.**

```bash
# 1. Crear un token vigente para una cuenta de prueba controlada.
curl -i '<STAGING_API>/auth/forgot-password' \
  -H 'Content-Type: application/json' \
  --data '{"email":"victima-staging@example.invalid"}'

# 2. No se conoce el token: se envía un operador Mongo.
curl -i '<STAGING_API>/auth/reset-password' \
  -H 'Content-Type: application/json' \
  --data '{"token":{"$ne":null},"newPassword":"Clave-Staging-Descartable-2026"}'

# Vulnerable: 200 y la contraseña de alguna cuenta con reset vigente cambia.
# Corregido: 400 antes de ejecutar una query.
```

Además, una prueba de regresión debe espiar `User.findOne` y confirmar que **no se invoca** cuando `token` no es string. El cierre de F2-001 no depende de `sanitizeFilter`; no habilitar esa opción sobre Mongoose 9.0.2 antes de actualizar a una versión corregida para el advisory aplicable.

### F2-002 — DoS de `express-rate-limit`

**Estado:** versión y advisory verificados offline; reproducción dual-stack **NO EJECUTADA**.

```bash
node -p "require('./backend/package-lock.json').packages['node_modules/express-rate-limit'].version"
npm --prefix backend audit --omit=dev
```

El primer comando devuelve `8.2.1`. El advisory oficial define afectado `>=8.2.0 <8.2.2` y documenta que varias IPv4-mapped producen `::/56`. La validación end-to-end debe ejecutarse detrás de la misma topología proxy que producción y comprobar que dos IPv4 distintas no comparten bucket después del upgrade.

### F2-003 — Escritura ilimitada de tareas

**Estado:** **NO EJECUTADO; prueba de abuso sólo en staging descartable.**

```bash
for i in $(seq 1 20); do
  curl -s -o /dev/null -w '%{http_code}\n' '<STAGING_API>/tasks' \
    -H 'Authorization: Bearer <TOKEN_DE_USUARIO_STAGING>' \
    -H 'Content-Type: application/json' \
    --data "{\"text\":\"marcador-cuota-$i\"}"
done
```

Actual: las 20 pueden crear documentos. Corregido: debe aparecer 429 al superar la ventana y un error de cuota estable al superar almacenamiento/cantidad.

### F2-004 — Procesamiento de voz no gobernado

**Estado:** revisión de código y especificación ejecutada; proveedor/región/retención reales **NO VERIFICABLES** sin navegador y contrato concretos.

```js
const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;
const recognition = SpeechRecognition && new SpeechRecognition();
console.table({
  apiDisponible: Boolean(recognition),
  soportaProcessLocally: Boolean(recognition && "processLocally" in recognition),
  processLocally: recognition?.processLocally
});
```

La app no configura `processLocally` ni un proveedor. Para cerrar el hallazgo hay que documentar por cada navegador soportado si el audio sale del dispositivo, capturar evidencia de red cuando sea observable y adjuntar DPA/región/retención.

### F2-005 — Limiter volátil y compartido

**Estado:** configuración verificada estáticamente; reinicio/multi-réplica **NO EJECUTADO**.

```bash
# Sólo staging. Consumir parte del bucket en registro y comprobar el remanente en login.
for i in $(seq 1 10); do
  curl -s -o /dev/null '<STAGING_API>/auth/register' \
    -H 'Content-Type: application/json' --data '{}'
done
curl -i '<STAGING_API>/auth/login' \
  -H 'Content-Type: application/json' --data '{}'
```

Repetir apuntando a réplicas distintas y después de reiniciar una instancia. Con store distribuido, el contador debe conservarse y cada operación debe tener política independiente.

### F2-006 — Tokens no revocados

**Estado:** **NO EJECUTADO; sólo cuenta staging controlada.**

```bash
# TOKEN_VIEJO se obtiene antes de logout o reset.
curl -i '<STAGING_API>/tasks' \
  -H 'Authorization: Bearer <TOKEN_VIEJO>'

# Tras borrar localStorage o cambiar la contraseña, repetir exactamente el curl.
# Actual: sigue autorizado hasta expirar. Corregido: 401.
```

### F2-007 — JWT en `localStorage` sin CSP del frontend

**Estado:** verificado en fuente y en el deployment público con una consulta de headers no destructiva. Vercel respondió por HTTPS con HSTS y los headers configurados, pero sin CSP, `Referrer-Policy` ni `Permissions-Policy`.

```js
console.log(Boolean(localStorage.getItem("token"))); // true después del login
console.log(document.querySelector('meta[http-equiv="Content-Security-Policy"]'));
```

```bash
curl -sI 'https://prompt-administrador.vercel.app' | grep -i '^content-security-policy:'
```

La consulta productiva no devolvió CSP. Esto confirma falta de esa defensa, no una XSS explotable.

### F2-008 — Enumeración

**Estado:** **NO EJECUTADO; no usar emails reales ni generar spam.**

```bash
curl -s -o /dev/null -w 'status=%{http_code} tiempo=%{time_total}\n' \
  '<STAGING_API>/auth/register' -H 'Content-Type: application/json' \
  --data '{"username":"fixture-existente","email":"fixture-existente@example.invalid","password":"ClaveFixture"}'

curl -s -o /dev/null -w 'status=%{http_code} tiempo=%{time_total}\n' \
  '<STAGING_API>/auth/login' -H 'Content-Type: application/json' \
  --data '{"email":"inexistente@example.invalid","password":"ClaveFixture"}'
```

Comparar contra fixtures existentes con varias muestras. El registro actual diferencia 409; para timing hay que usar distribución y no una sola medición.

### F2-009 — Tokens en claro y verificación sin expiración

**Estado:** asignaciones y schema verificados estáticamente; comparación DB/mail **NO EJECUTADA**.

```js
// Sólo DB de integración y mail sink. Nunca imprimir el token.
const saved = await User.findOne({ email: fixtureEmail })
  .select("resetPasswordToken verificationToken resetPasswordExpires");
console.log({
  resetCoincideConMail: saved.resetPasswordToken === tokenCapturadoEnMail,
  verificacionCoincideConMail: saved.verificationToken === verificationCapturadoEnMail,
  verificacionTieneExpiracion: "verificationExpires" in saved.toObject()
});
// Actual: true, true, false.
```

Después del fix, la igualdad con el token raw debe ser falsa y ambos flujos deben rechazar tokens expirados.

### F2-010 — Cuenta sin verificar utilizable

**Estado:** **NO EJECUTADO; crea cuenta, sólo staging con mail sink.**

```bash
curl -i '<STAGING_API>/auth/register' \
  -H 'Content-Type: application/json' \
  --data '{"username":"sin-verificar-fixture","email":"sin-verificar@example.invalid","password":"ClaveFixture"}'

curl -i '<STAGING_API>/auth/login' \
  -H 'Content-Type: application/json' \
  --data '{"email":"sin-verificar@example.invalid","password":"ClaveFixture"}'
# Actual: 200 sin abrir el link. Política corregida: 403/estado definido.
```

### F2-011 — HTML injection en emails

**Estado:** interpolaciones verificadas estáticamente; prueba local **NO EJECUTADA**.

```bash
node --input-type=module -e \
  "import {resetPasswordEmailTemplate,errorEmailTemplate} from './backend/src/templates/email.js';
   const marker='<b data-audit=\"1\">MARCADOR</b>';
   console.log(resetPasswordEmailTemplate(marker,'https://example.invalid').includes(marker));
   console.log(errorEmailTemplate({date:'x',method:'GET',url:marker,ip:'x',userAgent:marker,responseTime:'1 ms'}).includes(marker));"
# Actual: true, true. Corregido: false, false.
```

No enviar el payload a buzones reales; usar un mail sink de pruebas.

### F2-012 — Logs con token/PII

**Estado:** formato verificado estáticamente; escritura de marcador **NO EJECUTADA**.

```bash
# Sólo staging. El marcador no es un token real.
MARKER='audit-token-no-secreto'
curl -s -o /dev/null "<STAGING_API>/auth/verify-email/$MARKER"
grep -q "$MARKER" "backend/log/$(date +%F).json" && echo 'URL sensible persistida'
```

Después del fix el log debe contener el nombre de ruta, por ejemplo `/auth/verify-email/:token`, nunca el marcador.

### F2-013 — Retención de transcripciones

**Estado:** flujo frontend → `Task.text` y ausencia de TTL verificados; persistencia temporal **NO EJECUTADA**.

```bash
curl -i '<STAGING_API>/tasks' \
  -H 'Authorization: Bearer <TOKEN_DE_USUARIO_STAGING>' \
  -H 'Content-Type: application/json' \
  --data '{"text":"marcador-voz-sin-PII"}'
```

```js
db.tasks.getIndexes() // Actual: índice userId; no hay expireAfterSeconds.
```

La verificación completa debe cubrir borrado de cuenta, replicas y backups según la política aprobada; el repo solo permite verificar borrado de tareas individuales.

### F2-014 — Hardening JWT

**Estado:** verificado estáticamente; no se usó ningún secreto real.

```bash
git grep -nE 'jwt\\.(sign|verify)|secret_key' -- backend/src
```

Una regresión debe firmar con issuer/audience incorrectos usando una clave **de test** y exigir 401. También debe comprobar que el proceso no arranca sin secret y que no existe fallback.

### F2-015 — Orígenes locales en producción

**Estado:** allowlist y comportamiento productivo verificados con consultas CORS no destructivas. El origen productivo y localhost recibieron ACAO; un origen arbitrario no.

```bash
curl -sI 'https://prompt-administrador-1.onrender.com/' -H 'Origin: https://evil.example' \
  | grep -i '^access-control-allow-origin:'
# Esperado actual: sin ACAO; el servidor puede responder HTTP, pero el browser no habilita CORS.

curl -sI 'https://prompt-administrador-1.onrender.com/' -H 'Origin: http://localhost:5173' \
  | grep -i '^access-control-allow-origin:'
# Actual: localhost permitido. Corregido en prod: sin ACAO.
```

### F2-016 — Patrones insuficientes de `.gitignore`

**Estado:** ejecutado por revisión de los tres `.gitignore`; no se crearon archivos.

```bash
git check-ignore -v \
  backend/.env.local backend/.env.production backend/ssl/key.pem frontend/ssl/key.pem
```

Actual: los paths de backend y PEM no quedan cubiertos de manera global. Después del fix deben resolverse a una regla explícita; `.env.example` debe seguir siendo versionable.

### F2-017 — Paquetes de seguridad inactivos/deprecated

**Estado:** verificado offline en manifiesto, imports y lockfile.

```bash
git grep -nE 'express-mongo-sanitize|xss-clean' -- ':!backend/package.json' ':!backend/package-lock.json'
grep -n -A4 'node_modules/xss-clean' backend/package-lock.json
```

El primer comando no encuentra imports; el segundo muestra el campo `deprecated`.

## Requiere decisión

### 1. Voz: local-only, proveedor gobernado o consentimiento

| Alternativa | Ventaja | Costo/riesgo |
|---|---|---|
| Local-only (`processLocally` cuando exista) | Minimiza salida de audio y dependencia contractual. | Cobertura desigual, descarga de modelos, más consumo y posible menor precisión. Hay que definir qué hacer en navegadores sin soporte. |
| STT server-side elegido por la organización | Proveedor, región, DPA, métricas y retención controlables; experiencia consistente. | Costo, backend de streaming, gestión de secretos y obligaciones de privacidad. |
| Mantener Web Speech con consentimiento informado | Menor cambio técnico inmediato. | El proveedor sigue dependiendo del navegador; no garantiza región/retención ni uniformidad. El aviso debe ser previo, específico y revocable. |

**F2-004 queda bloqueado por esta decisión.** No corresponde ocultar el riesgo detrás del permiso genérico de micrófono del navegador.

### 2. Sesiones: cookie, revocación y compatibilidad

Mover el JWT de `localStorage` a cookie `HttpOnly` reduce robo por XSS, pero obliga a:

- cambiar el cliente para dejar de construir `Authorization`;
- definir `SameSite`, dominio y CORS con credenciales;
- agregar protección CSRF para operaciones mutables;
- decidir refresh rotation, sesiones múltiples y cierre remoto.

Como cambio menos disruptivo se puede mantener bearer, acortar TTL, guardar access token sólo en memoria y validar `tokenVersion`/`passwordChangedAt`. Revocar tras reset es prioritario. **F2-006/F2-007 requieren una decisión de sesión antes de romper clientes existentes.**

### 3. Verificación de cuentas históricas

Activar de golpe el bloque comentado puede bloquear usuarios creados antes del flujo de verificación o usuarios cuyo email nunca salió. Opciones:

1. enforcement sólo para nuevas altas y migración gradual;
2. ventana de gracia con reenvío de enlace;
3. verificación obligatoria inmediata con soporte/migración previa.

La opción debe incluir expiración real y hash del token. **F2-010 no debe corregirse con un simple “descomentar”.**

### 4. Cuotas y retención

Producto/legal/infra deben fijar:

- máximo de tareas, bytes por tarea y bytes totales por usuario;
- rate de escritura normal y bursts permitidos;
- retención de tareas/transcripciones completadas;
- borrado de cuenta, exportación y tratamiento de backups;
- necesidad de cifrado de campo además del cifrado de infraestructura.

Se puede aplicar de inmediato un límite conservador de requests para F2-003, pero la corrección completa y F2-013 necesitan estos valores.

## Dependencias

Los comandos usados para la foto fueron:

```bash
npm --prefix backend audit --omit=dev
npm --prefix backend audit
npm --prefix frontend audit --omit=dev
npm --prefix frontend audit
```

`npm audit` terminó con código 1 porque hay advisories.

### Backend

| Árbol | Críticas | Altas | Medias | Bajas | Total |
|---|---:|---:|---:|---:|---:|
| Producción | 0 | 5 | 3 | 1 | 9 |
| Total | 0 | 5 | 3 | 1 | 9 |

- **Alcanzable y reportado:** `express-rate-limit@8.2.1`, GHSA-46wh-pxpv-q5gq → F2-002.
- Advisory de Mongoose vinculado a `sanitizeFilter`: el lock actual contiene Mongoose 9.0.2, reportado vulnerable si esa opción se habilita. Hoy el repo no la habilita ni la llama, por lo que esa ruta del paquete no se considera alcanzable. **No debe usarse para corregir F2-001 sobre la versión actual**: primero hay que actualizar Mongoose a una versión corregida según el advisory vigente. El fix inmediato de F2-001 es contrato estricto, rechazo de operadores y orden correcto del middleware.
- Advisories de Nodemailer sobre modos raw/sandbox: no alcanzables desde `sendEmail`, que arma `from`, `to`, `subject` y `html` sin aceptar objetos raw ni transport sandbox desde requests.
- `path-to-regexp`, `lodash`, `morgan`, `qs`, `body-parser` e `ip-address`: no se encontró un camino desde input hacia las precondiciones vulnerables en el uso actual, salvo `ip-address` como parte del advisory ya consolidado en F2-002.
- Recomendación: actualizar igualmente en una rama controlada, releer changelogs y sostener tests de regresión. “No alcanzable hoy” no significa “ignorable para siempre”.

### Frontend

| Árbol | Críticas | Altas | Medias | Bajas | Total |
|---|---:|---:|---:|---:|---:|
| Producción | 0 | 2 | 0 | 0 | 2 |
| Total | 0 | 10 | 1 | 1 | 12 |

- Las 2 Altas de producción corresponden a React Router 7.10. En este repo se usa `BrowserRouter` declarativo y destinos constantes; no se encontró uso del modo/flujo requerido por esos advisories. Se clasifican no alcanzables con el código actual, pero se recomienda upgrade y pruebas de navegación/auth.
- Las restantes del árbol total están en tooling de desarrollo —Vite/Rollup/Babel/ESLint/PostCSS— y no se sirven como runtime de la SPA. Sí pueden afectar CI o una workstation al procesar input no confiable; no deben confundirse con exposición del servidor de producción.

### Integridad del lockfile

- `backend`: 118 paquetes con versión; 0 `resolved` no-HTTPS y 0 paquetes resueltos sin `integrity`.
- `frontend`: 222 paquetes con versión; 0 `resolved` no-HTTPS y 0 paquetes resueltos sin `integrity`.
- No hay `dist/` versionado.

## Secretos e historial

Resultado consolidado:

- **0 secretos reales encontrados** en los 52 archivos trackeados actuales.
- **0 secretos reales encontrados** en los 11 commits alcanzables por las referencias Git locales.
- No hay `.env`, claves/certificados, JWT reales, API keys de voz/LLM/STT ni credenciales versionadas.
- `render.yaml` contiene nombres de variables/configuración, no valores secretos.
- Las coincidencias actuales son lecturas de `process.env` y el literal inseguro de fallback `secret_key` de F2-014; ese literal no es una credencial filtrada.
- No existe bundle `dist` versionado donde Vite pudiera haber embebido variables `VITE_*`.

Esto no elimina la necesidad de rotación si alguna clave estuvo publicada fuera de las referencias locales. Agregar secret scanning continuo y corregir F2-016.

## Verificaciones negativas

| Control | Resultado verificado |
|---|---|
| IDOR / autorización a nivel objeto | **No encontrado.** Listado filtra por `userId`; GET/PATCH/DELETE por ID usan `{ _id: id, userId: req.user.id }`; creación fuerza `userId` desde el JWT. |
| Mass assignment | **No encontrado.** Registro allowlistea `username`, `email`, `password`; tareas allowlistean `text`/`done`. No hay `new Model(req.body)` ni update con `req.body` completo. |
| Escalada de rol | **No aplica hoy.** No existe campo `role`, middleware RBAC ni endpoints administrativos. |
| Upload/path traversal | **No aplica.** No hay multipart, Multer, escritura de audio ni nombre de archivo controlado por usuario. |
| WebSocket/SSE | **No existen.** No hay servidor/socket, `WebSocket`, `EventSource` ni handshake que auditar. |
| Audio persistido por la app | **No encontrado.** Se usa Web Speech del navegador; el backend recibe texto de tarea, no buffers de audio. El procesamiento remoto posible queda en F2-004. |
| Secretos de STT/TTS/LLM en frontend | **No encontrados.** No hay SDK ni API key de esos proveedores. |
| Logging de credenciales | El logger no incluye `Authorization`, password, body ni transcripción de manera explícita. Sí registra URL/PII y stdout con email: F2-012. Los objetos de error completos deben reducirse. |
| Renderizado XSS directo en React | **No encontrado.** No hay `dangerouslySetInnerHTML`; React renderiza `task.text` como texto. Esto no resuelve HTML de emails ni el riesgo futuro de token en `localStorage`. |
| CORS wildcard + credentials | **No encontrado.** La consulta productiva confirmó ACAO para el frontend permitido y localhost, pero no para un origen arbitrario. No hay wildcard; localhost en producción queda en F2-015. |
| Headers backend | Verificado en la respuesta pública 200 de Render: HSTS y headers de Helmet presentes, sin `X-Powered-By`. `Server: cloudflare`, `CF-RAY` y `x-render-origin-server: Render` evidencian las capas públicas. La CSP del API no protege el documento SPA. |
| Headers frontend | Verificado en Vercel: HTTPS/HSTS y los headers declarados (`X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`) están presentes; faltan CSP, `Referrer-Policy` y `Permissions-Policy`. |
| HTTPS | Verificado contra ambos endpoints públicos: sirven por HTTPS y publican HSTS. El backend interno puede usar HTTP detrás del edge y el force-HTTPS de Express está comentado; sin dashboards ni topología interna no se verificó el tramo privado ni la semántica exacta de `X-Forwarded-For`. |
| JWT expiry/secret de arranque | Expiración de 1 hora, razonable para access token. `validateEnv` exige `JWT_SECRET` en el arranque normal; hardening pendiente en F2-014. |
| Límite de body | JSON y urlencoded limitados a 10 KiB. No sustituye validación de tipos, longitud de campo, rate limit ni cuota. |

## Plan de corrección inmediata — sólo Críticos y Altos

| Orden | ID | Disposición | Acción | Compatibilidad |
|---:|---|---|---|---|
| 1 | F2-001 | **Fix inmediato** | Contrato estricto del reset, rechazo de operadores, composición correcta y regresión de NoSQL injection. | Compatible con clientes válidos. Rechaza bodies antes aceptados pero inválidos. No mover sin más el sanitizador actual porque modificaría texto normal. |
| 2 | F2-002 | **Fix inmediato** | Upgrade de `express-rate-limit` a `>=8.2.2`, lockfile y prueba dual-stack/proxy. | Esperable compatible; revisar changelog y headers/clave efectiva. |
| 3 | F2-003 | **Fix parcial inmediato + decisión** | Limiter post-auth para escrituras con clave por usuario/IP y límites de tamaño explícitos. Definir después cuota durable de storage. | Introduce 429/413 bajo abuso o bursts; documentar contrato. La cuota exacta requiere producto/infra. |
| 4 | F2-004 | **Requiere decisión** | Elegir modelo de procesamiento y privacidad; implementar aviso/consentimiento y controles acordes. | Cambiar a local-only o STT propio puede alterar soporte, latencia, costo y precisión; no aplicar unilateralmente. |

Al corte de este documento no se modificó código. Los únicos fixes C/A completamente compatibles para aplicar primero son **F2-001** y **F2-002**. **F2-003** admite mitigación inmediata, pero no cierre completo sin cuota aprobada. **F2-004** no debe marcarse resuelto sin decisión y evidencia del flujo real de audio.
