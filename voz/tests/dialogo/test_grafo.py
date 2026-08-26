"""El grafo tiene que hacer LO MISMO que el caso de uso directo.

Si el grafo se comporta distinto, entonces LangGraph no está orquestando la
lógica: la está reimplementando, que es exactamente el problema que un grafo
debería evitar.

El test de checkpointing es el que justifica todo: la conversación sobrevive
entre invocaciones separadas, que es lo que hace posible que el "sí" del
usuario encuentre la pregunta que se le hizo antes.
"""

import pytest
from langgraph.checkpoint.memory import InMemorySaver

from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.dialogo.domain.decision import Accion
from asistente_voz.dialogo.domain.estado import EstadoConversacion
from asistente_voz.dialogo.infrastructure.grafo import construir_grafo
from asistente_voz.tareas.domain.tarea import Tarea
from asistente_voz.tareas.infrastructure.repositorio_en_memoria import RepositorioEnMemoria
from asistente_voz.transcripcion.infrastructure.transcriptor_falso import TranscriptorFalso


@pytest.fixture
def tareas():
    return [
        Tarea(id="1", texto="Preparar la reunión del lunes", hecha=False),
        Tarea(id="2", texto="Comprar leche", hecha=False),
    ]


def armar(tareas=None, checkpointer=None):
    repositorio = RepositorioEnMemoria(tareas or [])
    grafo = construir_grafo(
        transcriptor=TranscriptorFalso([""]),
        comprensor=ComprensorPorReglas(),
        repositorio=repositorio,
        checkpointer=checkpointer,
    )
    return grafo, repositorio


def entrada(texto: str, conversacion=None) -> dict:
    return {
        "texto": texto,
        "audio": None,
        "conversacion": conversacion or EstadoConversacion.vacio(),
    }


class TestEquivalenciaConElCasoDeUso:
    async def test_crear_guarda_la_tarea(self):
        grafo, repositorio = armar()
        await grafo.ainvoke(entrada("anotá comprar pan"))
        assert [t.texto for t in await repositorio.listar()] == ["comprar pan"]

    async def test_completar_por_referencia(self, tareas):
        grafo, repositorio = armar(tareas)
        await grafo.ainvoke(entrada("completá la de la leche"))
        leche = next(t for t in await repositorio.listar() if t.id == "2")
        assert leche.hecha is True

    async def test_listar_no_modifica_nada(self, tareas):
        grafo, repositorio = armar(tareas)
        resultado = await grafo.ainvoke(entrada("qué tengo pendiente"))
        assert "2 tareas pendientes" in resultado["mensaje"]
        assert len(await repositorio.listar()) == 2

    async def test_lo_que_no_se_entiende_se_rechaza_sin_dejar_nada_pendiente(self, tareas):
        grafo, _ = armar(tareas)
        resultado = await grafo.ainvoke(entrada("qué lindo día"))
        assert resultado["decision"].accion is Accion.RECHAZAR
        assert resultado["conversacion"].esperando_confirmacion is False

    async def test_borrar_pide_confirmacion_y_no_borra(self, tareas):
        grafo, repositorio = armar(tareas)
        resultado = await grafo.ainvoke(entrada("borrá la de la leche"))
        assert resultado["decision"].accion is Accion.CONFIRMAR
        assert resultado["conversacion"].esperando_confirmacion is True
        assert len(await repositorio.listar()) == 2


class TestMemoriaPersistente:
    """Lo que el grafo aporta y el caso de uso directo no."""

    async def test_la_conversacion_sobrevive_entre_invocaciones(self, tareas):
        grafo, repositorio = armar(tareas, checkpointer=InMemorySaver())
        hilo = {"configurable": {"thread_id": "usuario-42"}}

        # Turno 1: pregunta.
        primero = await grafo.ainvoke(entrada("borrá la de la leche"), hilo)
        assert primero["conversacion"].esperando_confirmacion is True
        assert len(await repositorio.listar()) == 2

        # Turno 2: SIN pasar el estado a mano. Lo recupera el checkpointer.
        segundo = await grafo.ainvoke({"texto": "dale", "audio": None}, hilo)

        assert segundo["conversacion"].esperando_confirmacion is False
        assert "2" not in [t.id for t in await repositorio.listar()]

    async def test_dos_hilos_no_se_pisan_el_contexto(self, tareas):
        # Dos usuarios distintos hablando a la vez. Si el estado se compartiera,
        # el "sí" de uno dispararía el borrado pendiente del otro.
        grafo, repositorio = armar(tareas, checkpointer=InMemorySaver())
        ana = {"configurable": {"thread_id": "ana"}}
        beto = {"configurable": {"thread_id": "beto"}}

        await grafo.ainvoke(entrada("borrá la de la leche"), ana)
        respuesta_beto = await grafo.ainvoke(entrada("dale"), beto)

        # Beto no tenía nada pendiente: su "dale" no ejecuta el borrado de Ana.
        assert respuesta_beto["decision"].accion is Accion.RECHAZAR
        assert len(await repositorio.listar()) == 2

    async def test_un_no_cancela_lo_pendiente_del_hilo(self, tareas):
        grafo, repositorio = armar(tareas, checkpointer=InMemorySaver())
        hilo = {"configurable": {"thread_id": "usuario-7"}}

        await grafo.ainvoke(entrada("borrá la de la leche"), hilo)
        segundo = await grafo.ainvoke({"texto": "no", "audio": None}, hilo)

        assert segundo["conversacion"].esperando_confirmacion is False
        assert len(await repositorio.listar()) == 2

    async def test_una_instruccion_nueva_reemplaza_lo_pendiente(self, tareas):
        grafo, repositorio = armar(tareas, checkpointer=InMemorySaver())
        hilo = {"configurable": {"thread_id": "usuario-9"}}

        await grafo.ainvoke(entrada("borrá la de la leche"), hilo)
        await grafo.ainvoke({"texto": "anotá comprar pan", "audio": None}, hilo)

        textos = [t.texto for t in await repositorio.listar()]
        assert "comprar pan" in textos
        assert "Comprar leche" in textos  # no se borró


class TestEstructura:
    def test_el_grafo_expone_su_topologia_para_documentarla(self):
        grafo, _ = armar()
        nodos = set(grafo.get_graph().nodes)
        assert {"transcribir", "comprender", "decidir", "ejecutar", "locutar"} <= nodos
