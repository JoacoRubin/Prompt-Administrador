"""El turno del asistente, expresado como grafo de LangGraph.

QUÉ APORTA EL GRAFO, Y QUÉ NO
─────────────────────────────
La lógica ya funciona sin LangGraph: `AtenderTurno` hace exactamente lo mismo
y se testea sin dependencias. El grafo NO agrega inteligencia. Agrega tres
cosas de operación, que en producción son las que importan:

1. CHECKPOINTING. El estado de cada conversación se persiste por `thread_id`.
   El asistente puede preguntar "¿elimino tal cosa?", el proceso reiniciarse, y
   el "sí" del usuario diez minutos después sigue encontrando su pregunta. Eso
   es memoria conversacional persistente de verdad, no una variable en RAM.

2. TRAZAS POR ETAPA. Con LANGSMITH_TRACING=true, cada nodo aparece por separado
   en LangSmith con su duración y su entrada y salida. Cuando un turno sale
   mal, se ve EN QUÉ NODO se torció, en vez de deducirlo de un log.

3. INTERRUPCIÓN. Los nodos que escriben se pueden pausar para aprobación humana
   sin reescribir el flujo.

Es infraestructura, no dominio: el grafo ORQUESTA: cada nodo delega en el
dominio o en un caso de uso, y no decide nada por su cuenta. Se puede borrar
este archivo entero y el asistente sigue funcionando.
"""

from __future__ import annotations

import time
from contextlib import contextmanager
from typing import Annotated, Any, TypedDict

from langgraph.graph import END, START, StateGraph

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.puertos import Comprensor, ContextoDeComprension
from asistente_voz.dialogo.domain.decision import Accion, Decision
from asistente_voz.dialogo.domain.estado import (
    EstadoConversacion,
    Respuesta,
    interpretar_respuesta,
)
from asistente_voz.dialogo.domain.politica import Politica
from asistente_voz.locucion.domain.puertos import Locutor
from asistente_voz.tareas.application.ejecutar_decision import EjecutarDecision
from asistente_voz.tareas.domain.puertos import RepositorioTareas
from asistente_voz.tareas.domain.tarea import Tarea
from asistente_voz.transcripcion.domain.puertos import Transcriptor
from asistente_voz.transcripcion.domain.transcripcion import Audio


def _ultimo(_anterior: Any, nuevo: Any) -> Any:
    """Reductor: gana el último valor escrito.

    Sin un reductor explícito, LangGraph rechaza que dos nodos escriban la misma
    clave. Acá el flujo es lineal y el valor más reciente es siempre el bueno.
    """
    return nuevo


def _fusionar_latencias(anterior: dict | None, nuevo: dict | None) -> dict:
    """Reductor: cada nodo aporta SU medición y ninguna pisa a la anterior.

    Con `_ultimo` el último nodo en escribir borraría el desglose de los
    previos, que es justamente lo que se quiere conservar: un total de dos
    segundos no dice si hay que optimizar el reconocimiento, el modelo o la
    síntesis. El desglose sí.
    """
    return {**(anterior or {}), **(nuevo or {})}


@contextmanager
def _cronometrar(etapa: str, destino: dict[str, float]):
    arranque = time.perf_counter()
    try:
        yield
    finally:
        destino[etapa] = (time.perf_counter() - arranque) * 1000


class EstadoDelGrafo(TypedDict, total=False):
    """Lo que viaja entre nodos.

    Los tipos son los del DOMINIO, no diccionarios sueltos. Un grafo que pasa
    `dict[str, Any]` entre nodos pierde toda la validación en el primer salto y
    los errores aparecen tres nodos después del que los causó.
    """

    audio: Annotated[Audio | None, _ultimo]
    texto: Annotated[str, _ultimo]
    conversacion: Annotated[EstadoConversacion, _ultimo]
    tareas: Annotated[list[Tarea], _ultimo]
    comando: Annotated[ComandoVoz | None, _ultimo]
    decision: Annotated[Decision | None, _ultimo]
    mensaje: Annotated[str, _ultimo]
    audio_respuesta: Annotated[bytes | None, _ultimo]
    # El backend de tareas no contestó. Corta el turno sin propagar la excepción.
    backend_caido: Annotated[bool, _ultimo]
    # Milisegundos por etapa. Cada nodo aporta la suya; el reductor las fusiona
    # en vez de pisarlas.
    latencias: Annotated[dict, _fusionar_latencias]
    # Cómo contestó el usuario a lo que había quedado pendiente. Es un campo
    # explícito y no una deducción a partir de `mensaje` o `decision`: con
    # checkpointing esos campos traen valores del turno ANTERIOR, y rutear
    # mirándolos manda el flujo a donde no va. Ver `_limpiar_el_turno`.
    respuesta_pendiente: Annotated[str, _ultimo]


def construir_grafo(
    transcriptor: Transcriptor,
    comprensor: Comprensor,
    repositorio: RepositorioTareas,
    locutor: Locutor | None = None,
    politica: Politica | None = None,
    checkpointer: Any | None = None,
):
    """Arma y compila el grafo. Devuelve un `CompiledStateGraph`."""

    politica = politica or Politica()
    ejecutor = EjecutarDecision(repositorio)

    def _limpiar_el_turno() -> dict[str, Any]:
        """Borra lo que pertenece al turno que terminó.

        Con checkpointing el estado SOBREVIVE entre invocaciones, que es
        justamente para lo que está. El costo es que los campos de trabajo
        llegan al turno siguiente con el valor viejo, y cualquier ruteo que los
        mire enseguida decide sobre datos del pasado. Lo que persiste a
        propósito es `conversacion`; el resto se limpia acá.
        """
        return {
            "mensaje": "",
            "decision": None,
            "comando": None,
            "audio_respuesta": None,
            "respuesta_pendiente": "",
            "backend_caido": False,
        }

    async def transcribir(estado: EstadoDelGrafo) -> dict[str, Any]:
        limpio = _limpiar_el_turno()
        audio = estado.get("audio")
        if audio is None:
            # Entrada por texto: es el camino por el que entraría WhatsApp.
            return {**limpio, "texto": estado.get("texto", "")}

        medicion: dict[str, float] = {}
        with _cronometrar("transcripcion_ms", medicion):
            transcripcion = await transcriptor.transcribir(audio)
        return {**limpio, "texto": transcripcion.texto, "latencias": medicion}

    async def resolver_pendiente(estado: EstadoDelGrafo) -> dict[str, Any]:
        """Un sí o un no cierran lo que quedó abierto en el turno anterior."""
        conversacion = estado["conversacion"]
        pendiente = conversacion.pendiente

        respuesta = interpretar_respuesta(estado["texto"])

        if respuesta is Respuesta.AFIRMATIVA:
            aprobada = Decision(
                accion=Accion.EJECUTAR,
                mensaje=pendiente.mensaje,
                comando=pendiente.comando,
                objetivo=pendiente.objetivo,
            )
            return {
                "decision": aprobada,
                "respuesta_pendiente": "si",
                "conversacion": conversacion.sin_pendiente(),
            }

        if respuesta is Respuesta.NEGATIVA:
            return {
                "decision": None,
                "mensaje": "Listo, no hago nada.",
                "respuesta_pendiente": "no",
                "conversacion": conversacion.sin_pendiente(),
            }

        # Ni sí ni no: se descarta lo pendiente y la frase sigue como comando nuevo.
        return {"respuesta_pendiente": "otra", "conversacion": conversacion.sin_pendiente()}

    async def cargar_tareas(estado: EstadoDelGrafo) -> dict[str, Any]:
        """Las tareas se piden antes de comprender: el comprensor las necesita
        para distinguir un título nuevo de una referencia a algo que existe.

        Si el backend no contesta, el turno termina HABLANDO en vez de propagar
        la excepción: un asistente de voz que falla tiene que fallar hablando.
        """
        medicion: dict[str, float] = {}
        try:
            with _cronometrar("carga_ms", medicion):
                tareas = await repositorio.listar()
        except Exception:
            return {
                "tareas": [],
                "mensaje": "No pude consultar tus tareas ahora mismo. Probá de nuevo en un momento.",
                "backend_caido": True,
                "latencias": medicion,
            }
        return {"tareas": tareas, "latencias": medicion}

    async def comprender(estado: EstadoDelGrafo) -> dict[str, Any]:
        medicion: dict[str, float] = {}
        with _cronometrar("comprension_ms", medicion):
            comando = await comprensor.comprender(
                estado["texto"],
                ContextoDeComprension(
                    tareas_actuales=tuple(t.texto for t in estado["tareas"]),
                    turnos_previos=estado["conversacion"].para_el_modelo(),
                ),
            )
        return {"comando": comando, "latencias": medicion}

    def decidir(estado: EstadoDelGrafo) -> dict[str, Any]:
        """El único nodo que decide, y no usa LLM. Ver `domain/politica.py`."""
        medicion: dict[str, float] = {}
        with _cronometrar("decision_ms", medicion):
            decision = politica.decidir(estado["comando"], estado["tareas"])
        return {"decision": decision, "mensaje": decision.mensaje, "latencias": medicion}

    async def ejecutar(estado: EstadoDelGrafo) -> dict[str, Any]:
        medicion: dict[str, float] = {}
        with _cronometrar("ejecucion_ms", medicion):
            resultado = await ejecutor.ejecutar(estado["decision"])
        return {
            "mensaje": resultado.mensaje,
            "conversacion": estado["conversacion"].sin_pendiente(),
            "latencias": medicion,
        }

    def registrar_pendiente(estado: EstadoDelGrafo) -> dict[str, Any]:
        decision = estado["decision"]
        return {"conversacion": estado["conversacion"].con_pendiente(decision)}

    async def locutar(estado: EstadoDelGrafo) -> dict[str, Any]:
        mensaje = estado.get("mensaje", "")
        conversacion = estado["conversacion"].con_turno(estado.get("texto", ""), mensaje)

        if locutor is None or not mensaje:
            return {"conversacion": conversacion}

        medicion: dict[str, float] = {}
        with _cronometrar("locucion_ms", medicion):
            locucion = await locutor.sintetizar(mensaje)
        return {
            "audio_respuesta": locucion.audio,
            "conversacion": conversacion,
            "latencias": medicion,
        }

    # ── Ruteo ───────────────────────────────────────────────────────────────

    def _hay_tareas_para_trabajar(estado: EstadoDelGrafo) -> str:
        """Con el backend caído no hay nada que comprender ni que decidir.

        Va derecho a locutar el mensaje de disculpa que dejó `cargar_tareas`.
        Seguir a `comprender` con la lista vacía haría que el asistente conteste
        "no tenés tareas pendientes", que es MENTIRA: no sabemos si tiene.
        """
        return "locutar" if estado.get("backend_caido") else "comprender"

    def hay_algo_pendiente(estado: EstadoDelGrafo) -> str:
        return "resolver_pendiente" if estado["conversacion"].esperando_confirmacion else "cargar_tareas"

    def despues_de_resolver(estado: EstadoDelGrafo) -> str:
        # Se rutea por el campo explícito, NO deduciendo de `decision` o
        # `mensaje`: con checkpointing esos traen el valor del turno anterior.
        return {
            "si": "ejecutar",
            "no": "locutar",
        }.get(estado.get("respuesta_pendiente", ""), "cargar_tareas")

    def despues_de_decidir(estado: EstadoDelGrafo) -> str:
        decision = estado["decision"]
        if decision.accion is Accion.EJECUTAR:
            return "ejecutar"
        if decision.requiere_respuesta_del_usuario:
            return "registrar_pendiente"
        return "locutar"  # RECHAZAR: no deja nada abierto

    grafo = StateGraph(EstadoDelGrafo)

    grafo.add_node("transcribir", transcribir)
    grafo.add_node("resolver_pendiente", resolver_pendiente)
    grafo.add_node("cargar_tareas", cargar_tareas)
    grafo.add_node("comprender", comprender)
    grafo.add_node("decidir", decidir)
    grafo.add_node("ejecutar", ejecutar)
    grafo.add_node("registrar_pendiente", registrar_pendiente)
    grafo.add_node("locutar", locutar)

    grafo.add_edge(START, "transcribir")
    grafo.add_conditional_edges("transcribir", hay_algo_pendiente,
                                ["resolver_pendiente", "cargar_tareas"])
    grafo.add_conditional_edges("resolver_pendiente", despues_de_resolver,
                                ["ejecutar", "locutar", "cargar_tareas"])
    grafo.add_conditional_edges("cargar_tareas", _hay_tareas_para_trabajar,
                                ["comprender", "locutar"])
    grafo.add_edge("comprender", "decidir")
    grafo.add_conditional_edges("decidir", despues_de_decidir,
                                ["ejecutar", "registrar_pendiente", "locutar"])
    grafo.add_edge("ejecutar", "locutar")
    grafo.add_edge("registrar_pendiente", "locutar")
    grafo.add_edge("locutar", END)

    return grafo.compile(checkpointer=checkpointer)
