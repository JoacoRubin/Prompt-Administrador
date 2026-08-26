// components/voz/PanelDeVoz.jsx — Elegir motor de voz y ver qué devolvió.
//
// POR QUÉ SE PUEDEN ELEGIR LOS DOS
// ────────────────────────────────
// La opción fácil era reemplazar la Web Speech API por el asistente. Se dejan
// los dos a propósito, porque la diferencia entre dictar y conversar solo se
// entiende viéndola:
//
//   Dictado    "Completá la de la reunión"  ─▶  crea una tarea llamada así
//   Asistente  "Completá la de la reunión"  ─▶  "Tengo más de una que coincide…"
//
// Además el asistente depende de un servicio que puede no estar levantado. Con
// el dictado como alternativa, la app sigue siendo usable igual.
import { Mic, Square, Loader2, MessageSquare } from 'lucide-react'

const MOTORES = {
  navegador: {
    nombre: 'Dictado del navegador',
    detalle: 'Web Speech API · guarda el texto tal cual'
  },
  asistente: {
    nombre: 'Asistente',
    detalle: 'Whisper propio · entiende intención y pregunta si duda'
  }
}

const COLOR_DE_ACCION = {
  EJECUTAR: 'accion-ejecutar',
  CONFIRMAR: 'accion-confirmar',
  ACLARAR: 'accion-aclarar',
  RECHAZAR: 'accion-rechazar'
}

const redondear = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`)

/**
 * El texto del botón de micrófono.
 *
 * Estas cadenas son CONTRATO: los tests de Home agarran el botón por su título,
 * y el caso sin soporte por la subcadena "no soporta". Cambiarlas rompe la
 * suite, y con razón — es la etiqueta que ve y escucha la persona.
 */
const etiquetaDelBoton = (soportado, procesando, escuchando) => {
  if (!soportado) return 'Este navegador no soporta el dictado por voz'
  if (procesando) return 'Procesando lo que dijiste'
  return escuchando ? 'Detener grabación' : 'Iniciar grabación'
}

/**
 * El panel NO muestra los errores de voz.
 *
 * Home ya tiene un aviso con `role="alert"` y nombre accesible propio ("Aviso
 * de dictado"), pensado para convivir con el de alta fallida sin ambigüedad.
 * Duplicarlo acá metía un tercer `alert` en la pantalla y volvía ambiguo lo que
 * antes era claro. La responsabilidad se queda donde ya estaba.
 */
export const PanelDeVoz = ({
  motor,
  onCambiarMotor,
  escuchando,
  procesando,
  soportado,
  onToggle,
  turno
}) => {
  return (
    <section className="panel-voz" aria-label="Entrada por voz">
      <div className="panel-voz__motores" role="radiogroup" aria-label="Motor de voz">
        {Object.entries(MOTORES).map(([clave, info]) => (
          <button
            key={clave}
            type="button"
            role="radio"
            aria-checked={motor === clave}
            className={`panel-voz__motor ${motor === clave ? 'activo' : ''}`}
            onClick={() => onCambiarMotor(clave)}
            disabled={escuchando || procesando}
          >
            <span className="panel-voz__motor-nombre">{info.nombre}</span>
            <span className="panel-voz__motor-detalle">{info.detalle}</span>
          </button>
        ))}
      </div>

      <div className="panel-voz__control">
        {/* `title` Y `aria-label` con el MISMO texto, y no uno solo.
            `title` da el tooltip al pasar el mouse, que es una función real de
            la interfaz; `aria-label` da el nombre accesible, porque el tooltip
            de `title` no lo anuncian todos los lectores de pantalla.
            Las cadenas son exactamente las que ya existían: los tests de Home
            agarran este botón por su título, y ese es el contrato del DOM. */}
        <button
          type="button"
          onClick={onToggle}
          disabled={!soportado || procesando}
          className={`btn-voice ${escuchando ? 'recording' : ''}`}
          title={etiquetaDelBoton(soportado, procesando, escuchando)}
          aria-label={etiquetaDelBoton(soportado, procesando, escuchando)}
        >
          {procesando
            ? <Loader2 size={20} className="girando" />
            : escuchando ? <Square size={20} /> : <Mic size={20} />}
        </button>

        <p className="panel-voz__estado" aria-live="polite">
          {!soportado && (
            motor === 'asistente'
              ? 'Este navegador no puede grabar audio. Podés escribir tus tareas a mano.'
              : 'Este navegador no soporta el dictado por voz. Podés escribir tus tareas a mano.'
          )}
          {soportado && procesando && 'Transcribiendo y entendiendo…'}
          {soportado && escuchando && 'Escuchando. Apretá de nuevo cuando termines.'}
          {soportado && !escuchando && !procesando && (
            motor === 'asistente'
              ? 'Probá: «completá la de la reunión» o «borrá la de la leche».'
              : 'Dictá el texto de la tarea.'
          )}
        </p>
      </div>

      {motor === 'asistente' && turno && (
        <div className="panel-voz__turno">
          <p className="panel-voz__oido">
            <MessageSquare size={14} aria-hidden="true" />
            {/* Se muestra la transcripción CRUDA, sin corregir: es la forma de
                ver el sesgo del reconocimiento en vez de esconderlo. */}
            <span>Escuché: «{turno.transcripcion}»</span>
          </p>

          <p className={`panel-voz__respuesta ${COLOR_DE_ACCION[turno.accion] ?? ''}`}>
            {turno.mensaje}
          </p>

          {turno.opciones?.length > 0 && (
            <ul className="panel-voz__opciones">
              {turno.opciones.map((opcion) => <li key={opcion}>{opcion}</li>)}
            </ul>
          )}

          <dl className="panel-voz__metricas">
            <div>
              <dt>Intención</dt>
              <dd>{turno.intencion?.toLowerCase().replace(/_/g, ' ') ?? '—'}</dd>
            </div>
            <div>
              <dt>Confianza</dt>
              <dd>{turno.confianza != null ? turno.confianza.toFixed(2) : '—'}</dd>
            </div>
            <div>
              <dt>Transcripción</dt>
              <dd>{redondear(turno.latencias?.transcripcion_ms ?? 0)}</dd>
            </div>
            <div>
              <dt>Hasta la respuesta</dt>
              <dd>{redondear(turno.latencias?.hasta_la_respuesta_ms ?? 0)}</dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  )
}
