"""Un turno completo del asistente, de punta a punta.

    audio ──▶ transcribir ──▶ comprender ──▶ decidir ──▶ ejecutar ──▶ locutar
                (Whisper)      (Gemini)      (dominio)    (backend)   (edge-tts)

Todo lo que este caso de uso toca son PUERTOS. No sabe que la transcripción es
Whisper ni que el backend es Express; solo conoce contratos. Esa es la razón
por la que la suite ejercita la cadena entera en milisegundos, sin red y sin
API key, enchufando dobles deterministas.

Cada etapa se cronometra por separado. Un asistente de voz se juzga por el
tiempo hasta la respuesta, y un total de 2 segundos no dice si hay que optimizar
el reconocimiento, el modelo o la síntesis. El desglose sí.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

from asistente_voz.comprension.domain.puertos import Comprensor, ContextoDeComprension
from asistente_voz.dialogo.domain.decision import Accion, Decision
from asistente_voz.dialogo.domain.estado import EstadoConversacion, Respuesta, interpretar_respuesta
from asistente_voz.dialogo.domain.politica import Politica
from asistente_voz.locucion.domain.puertos import Locucion, Locutor
from asistente_voz.tareas.application.ejecutar_decision import EjecutarDecision
from asistente_voz.tareas.domain.puertos import RepositorioTareas
from asistente_voz.transcripcion.domain.puertos import Transcriptor
from asistente_voz.transcripcion.domain.transcripcion import Audio, Transcripcion


@dataclass(frozen=True, slots=True)
class Latencias:
    """El desglose por etapa, en milisegundos."""

    transcripcion: float = 0.0
    comprension: float = 0.0
    decision: float = 0.0
    ejecucion: float = 0.0
    locucion: float = 0.0

    @property
    def total(self) -> float:
        return (
            self.transcripcion
            + self.comprension
            + self.decision
            + self.ejecucion
            + self.locucion
        )

    @property
    def hasta_la_respuesta(self) -> float:
        """Lo que el usuario espera antes de escuchar algo.

        Excluye la locución porque el audio se puede empezar a reproducir
        mientras se sintetiza. Es la métrica honesta de percepción."""
        return self.total - self.locucion

    def como_dict(self) -> dict[str, float]:
        return {
            "transcripcion_ms": round(self.transcripcion, 1),
            "comprension_ms": round(self.comprension, 1),
            "decision_ms": round(self.decision, 1),
            "ejecucion_ms": round(self.ejecucion, 1),
            "locucion_ms": round(self.locucion, 1),
            "total_ms": round(self.total, 1),
            "hasta_la_respuesta_ms": round(self.hasta_la_respuesta, 1),
        }


@dataclass(frozen=True, slots=True)
class ResultadoTurno:
    transcripcion: Transcripcion
    decision: Decision | None
    mensaje: str
    estado: EstadoConversacion
    locucion: Locucion | None = None
    latencias: Latencias = field(default_factory=Latencias)

    @property
    def se_ejecuto(self) -> bool:
        return self.decision is not None and self.decision.accion is Accion.EJECUTAR


class _Cronometro:
    def __enter__(self) -> _Cronometro:
        self._arranque = time.perf_counter()
        return self

    def __exit__(self, *_) -> None:
        self.ms = (time.perf_counter() - self._arranque) * 1000

    ms: float = 0.0


class AtenderTurno:
    def __init__(
        self,
        transcriptor: Transcriptor,
        comprensor: Comprensor,
        repositorio: RepositorioTareas,
        locutor: Locutor | None = None,
        politica: Politica | None = None,
    ) -> None:
        self._transcriptor = transcriptor
        self._comprensor = comprensor
        self._repositorio = repositorio
        self._locutor = locutor
        self._politica = politica or Politica()
        self._ejecutor = EjecutarDecision(repositorio)

    async def desde_audio(
        self, audio: Audio, estado: EstadoConversacion | None = None
    ) -> ResultadoTurno:
        with _Cronometro() as reloj:
            transcripcion = await self._transcriptor.transcribir(audio)

        if transcripcion.esta_vacia:
            # Silencio o ruido. Contestar "no entendí" es mejor que procesar
            # una cadena vacía y contestar cualquier cosa.
            return await self._respuesta_simple(
                "No escuché nada. ¿Me lo repetís?",
                transcripcion,
                estado or EstadoConversacion.vacio(),
                Latencias(transcripcion=reloj.ms),
            )

        return await self._procesar(
            transcripcion, estado or EstadoConversacion.vacio(), Latencias(transcripcion=reloj.ms)
        )

    async def desde_texto(
        self, texto: str, estado: EstadoConversacion | None = None
    ) -> ResultadoTurno:
        """Misma cadena, salteando el reconocimiento.

        No es solo una comodidad de tests: es el punto de entrada por el que
        entraría WhatsApp, que ya llega en texto."""
        transcripcion = Transcripcion(texto=texto, confianza=1.0, motor="texto-directo")
        return await self._procesar(transcripcion, estado or EstadoConversacion.vacio(), Latencias())

    async def _procesar(
        self, transcripcion: Transcripcion, estado: EstadoConversacion, latencias: Latencias
    ) -> ResultadoTurno:
        # Si hay algo esperando un sí o un no, ESO manda. Comprender la frase
        # desde cero acá haría que "sí" se interprete como un comando suelto.
        if estado.esperando_confirmacion:
            resuelto = await self._resolver_pendiente(transcripcion, estado, latencias)
            if resuelto is not None:
                return resuelto
            # Respuesta.OTRA: no era un sí ni un no, así que se descarta lo
            # pendiente y la frase se procesa como un comando nuevo.
            estado = estado.sin_pendiente()

        # Las tareas se piden ANTES de comprender porque el comprensor las
        # necesita para distinguir un título nuevo de una referencia. Si el
        # backend no contesta, no hay forma de seguir — pero tampoco hay razón
        # para que el usuario reciba un stack trace: un asistente de voz que
        # falla tiene que fallar HABLANDO.
        try:
            tareas = await self._repositorio.listar()
        except Exception:
            return await self._respuesta_simple(
                "No pude consultar tus tareas ahora mismo. Probá de nuevo en un momento.",
                transcripcion,
                estado,
                latencias,
            )

        with _Cronometro() as reloj:
            comando = await self._comprensor.comprender(
                transcripcion.texto,
                ContextoDeComprension(
                    tareas_actuales=tuple(t.texto for t in tareas),
                    turnos_previos=estado.para_el_modelo(),
                ),
            )
        latencias = _con(latencias, comprension=reloj.ms)

        with _Cronometro() as reloj:
            decision = self._politica.decidir(comando, tareas)
        latencias = _con(latencias, decision=reloj.ms)

        return await self._aplicar(decision, transcripcion, estado, latencias)

    async def _resolver_pendiente(
        self, transcripcion: Transcripcion, estado: EstadoConversacion, latencias: Latencias
    ) -> ResultadoTurno | None:
        """Devuelve `None` si la respuesta no era un sí ni un no."""
        respuesta = interpretar_respuesta(transcripcion.texto)
        pendiente = estado.pendiente

        if respuesta is Respuesta.AFIRMATIVA:
            aprobada = Decision(
                accion=Accion.EJECUTAR,
                mensaje=pendiente.mensaje,
                comando=pendiente.comando,
                objetivo=pendiente.objetivo,
            )
            return await self._aplicar(
                aprobada, transcripcion, estado.sin_pendiente(), latencias
            )

        if respuesta is Respuesta.NEGATIVA:
            return await self._respuesta_simple(
                "Listo, no hago nada.", transcripcion, estado.sin_pendiente(), latencias
            )

        return None

    async def _aplicar(
        self,
        decision: Decision,
        transcripcion: Transcripcion,
        estado: EstadoConversacion,
        latencias: Latencias,
    ) -> ResultadoTurno:
        if decision.accion is Accion.EJECUTAR:
            with _Cronometro() as reloj:
                resultado = await self._ejecutor.ejecutar(decision)
            latencias = _con(latencias, ejecucion=reloj.ms)
            mensaje = resultado.mensaje
            estado_final = estado.sin_pendiente()
        else:
            mensaje = decision.mensaje
            # Confirmar y aclarar dejan al asistente esperando una respuesta.
            # Rechazar NO: no hay nada pendiente que un "sí" pueda completar, y
            # dejarlo colgado haría que el siguiente "dale" ejecute un fantasma.
            estado_final = (
                estado.con_pendiente(decision)
                if decision.requiere_respuesta_del_usuario
                else estado.sin_pendiente()
            )

        locucion, latencias = await self._locutar(mensaje, latencias)

        return ResultadoTurno(
            transcripcion=transcripcion,
            decision=decision,
            mensaje=mensaje,
            estado=estado_final.con_turno(transcripcion.texto, mensaje),
            locucion=locucion,
            latencias=latencias,
        )

    async def _respuesta_simple(
        self,
        mensaje: str,
        transcripcion: Transcripcion,
        estado: EstadoConversacion,
        latencias: Latencias,
    ) -> ResultadoTurno:
        locucion, latencias = await self._locutar(mensaje, latencias)
        return ResultadoTurno(
            transcripcion=transcripcion,
            decision=None,
            mensaje=mensaje,
            estado=estado.con_turno(transcripcion.texto, mensaje),
            locucion=locucion,
            latencias=latencias,
        )

    async def _locutar(
        self, mensaje: str, latencias: Latencias
    ) -> tuple[Locucion | None, Latencias]:
        if self._locutor is None:
            return None, latencias
        with _Cronometro() as reloj:
            locucion = await self._locutor.sintetizar(mensaje)
        return locucion, _con(latencias, locucion=reloj.ms)


def _con(latencias: Latencias, **cambios: float) -> Latencias:
    """`Latencias` es inmutable: acumular produce una instancia nueva."""
    return Latencias(
        transcripcion=cambios.get("transcripcion", latencias.transcripcion),
        comprension=cambios.get("comprension", latencias.comprension),
        decision=cambios.get("decision", latencias.decision),
        ejecucion=cambios.get("ejecucion", latencias.ejecucion),
        locucion=cambios.get("locucion", latencias.locucion),
    )
