"""La cadena completa, en conversaciones de varios turnos.

Estos son los tests que demuestran que esto es un ASISTENTE y no un dictado:
el sistema hace una pregunta, la respuesta del usuario solo tiene sentido a la
luz de esa pregunta, y el asistente actúa en consecuencia.

Corre entero sin red, sin API key y sin modelo descargado, porque cada etapa
está detrás de un puerto y en los tests se enchufan dobles deterministas.
"""

import pytest

from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.dialogo.application.atender_turno import AtenderTurno
from asistente_voz.dialogo.domain.decision import Accion
from asistente_voz.tareas.domain.tarea import Tarea
from asistente_voz.tareas.infrastructure.repositorio_en_memoria import RepositorioEnMemoria
from asistente_voz.transcripcion.infrastructure.transcriptor_falso import TranscriptorFalso


def armar(tareas=None, transcripciones=None):
    repositorio = RepositorioEnMemoria(tareas or [])
    asistente = AtenderTurno(
        transcriptor=TranscriptorFalso(transcripciones or [""]),
        comprensor=ComprensorPorReglas(),
        repositorio=repositorio,
    )
    return asistente, repositorio


@pytest.fixture
def tareas_iniciales():
    return [
        Tarea(id="1", texto="Preparar la reunión del lunes", hecha=False),
        Tarea(id="2", texto="Comprar leche", hecha=False),
        Tarea(id="3", texto="Mandar el informe de la reunión", hecha=False),
        Tarea(id="4", texto="Turno con el dentista", hecha=True),
    ]


class TestUnSoloTurno:
    async def test_crear_una_tarea_la_guarda_de_verdad(self):
        asistente, repositorio = armar()
        resultado = await asistente.desde_texto("anotá comprar pan")

        assert resultado.se_ejecuto is True
        assert [t.texto for t in await repositorio.listar()] == ["comprar pan"]

    async def test_completar_por_referencia_marca_la_tarea_correcta(self, tareas_iniciales):
        asistente, repositorio = armar(tareas_iniciales)
        resultado = await asistente.desde_texto("completá la de la leche")

        assert resultado.se_ejecuto is True
        leche = next(t for t in await repositorio.listar() if t.id == "2")
        assert leche.hecha is True

    async def test_listar_lee_solo_las_pendientes(self, tareas_iniciales):
        asistente, _ = armar(tareas_iniciales)
        resultado = await asistente.desde_texto("qué tengo pendiente")

        assert "3 tareas pendientes" in resultado.mensaje
        # La del dentista está hecha: no se lee.
        assert "dentista" not in resultado.mensaje

    async def test_lo_que_no_es_un_comando_se_rechaza_sin_tocar_nada(self, tareas_iniciales):
        asistente, repositorio = armar(tareas_iniciales)
        resultado = await asistente.desde_texto("qué lindo día hace hoy")

        assert resultado.decision.accion is Accion.RECHAZAR
        assert len(await repositorio.listar()) == 4


class TestDesambiguacionEnDosTurnos:
    """El caso que separa un asistente de un dictado."""

    async def test_una_referencia_ambigua_pregunta_en_vez_de_adivinar(self, tareas_iniciales):
        asistente, repositorio = armar(tareas_iniciales)
        resultado = await asistente.desde_texto("completá la de la reunión")

        assert resultado.decision.accion is Accion.ACLARAR
        assert len(resultado.decision.opciones) == 2
        # Nada se tocó mientras no se sepa cuál.
        assert all(not t.hecha for t in await repositorio.listar() if t.id in {"1", "3"})

    async def test_al_precisar_en_el_segundo_turno_ejecuta(self, tareas_iniciales):
        asistente, repositorio = armar(tareas_iniciales)

        primero = await asistente.desde_texto("completá la de la reunión")
        assert primero.decision.accion is Accion.ACLARAR

        segundo = await asistente.desde_texto(
            "completá la del informe", estado=primero.estado
        )
        assert segundo.se_ejecuto is True

        informe = next(t for t in await repositorio.listar() if t.id == "3")
        assert informe.hecha is True


class TestConfirmacionDeBorrado:
    async def test_borrar_pregunta_antes_de_borrar(self, tareas_iniciales):
        asistente, repositorio = armar(tareas_iniciales)
        resultado = await asistente.desde_texto("borrá la de la leche")

        assert resultado.decision.accion is Accion.CONFIRMAR
        assert resultado.estado.esperando_confirmacion is True
        # Todavía está: preguntar no es hacer.
        assert len(await repositorio.listar()) == 4

    async def test_un_si_en_el_turno_siguiente_completa_el_borrado(self, tareas_iniciales):
        asistente, repositorio = armar(tareas_iniciales)

        pregunta = await asistente.desde_texto("borrá la de la leche")
        respuesta = await asistente.desde_texto("dale", estado=pregunta.estado)

        assert respuesta.se_ejecuto is True
        assert respuesta.estado.esperando_confirmacion is False
        assert "2" not in [t.id for t in await repositorio.listar()]

    async def test_un_no_cancela_y_no_borra_nada(self, tareas_iniciales):
        asistente, repositorio = armar(tareas_iniciales)

        pregunta = await asistente.desde_texto("borrá la de la leche")
        respuesta = await asistente.desde_texto("no", estado=pregunta.estado)

        assert respuesta.se_ejecuto is False
        assert respuesta.estado.esperando_confirmacion is False
        assert len(await repositorio.listar()) == 4

    async def test_una_instruccion_nueva_reemplaza_la_pregunta_pendiente(self, tareas_iniciales):
        # "Borrá la leche" / "no, mejor anotá comprar pan": el usuario cambió de
        # tema. Tratar eso como un "no" a secas dejaría la instrucción sin atender.
        asistente, repositorio = armar(tareas_iniciales)

        pregunta = await asistente.desde_texto("borrá la de la leche")
        nueva = await asistente.desde_texto("anotá comprar pan", estado=pregunta.estado)

        assert nueva.se_ejecuto is True
        assert nueva.estado.esperando_confirmacion is False
        textos = [t.texto for t in await repositorio.listar()]
        assert "comprar pan" in textos
        assert "Comprar leche" in textos  # no se borró


class TestMemoriaEntreTurnos:
    async def test_el_historial_se_acumula(self, tareas_iniciales):
        asistente, _ = armar(tareas_iniciales)

        uno = await asistente.desde_texto("anotá comprar pan")
        dos = await asistente.desde_texto("qué tengo pendiente", estado=uno.estado)

        assert len(dos.estado.turnos) == 2
        assert dos.estado.turnos[0].usuario == "anotá comprar pan"

    async def test_sin_pasar_estado_cada_turno_arranca_de_cero(self, tareas_iniciales):
        # Un "sí" sin contexto no ejecuta nada: es la protección contra que un
        # pedido perdido dispare una acción que nadie pidió.
        asistente, repositorio = armar(tareas_iniciales)

        await asistente.desde_texto("borrá la de la leche")
        suelto = await asistente.desde_texto("dale")

        assert suelto.se_ejecuto is False
        assert len(await repositorio.listar()) == 4


class TestEntradaPorAudio:
    async def test_transcribe_y_ejecuta(self):
        from asistente_voz.transcripcion.domain.transcripcion import Audio

        repositorio = RepositorioEnMemoria([])
        asistente = AtenderTurno(
            transcriptor=TranscriptorFalso(["anotá comprar pan"]),
            comprensor=ComprensorPorReglas(),
            repositorio=repositorio,
        )
        resultado = await asistente.desde_audio(Audio(contenido=b"fingido"))

        assert resultado.transcripcion.texto == "anotá comprar pan"
        assert resultado.se_ejecuto is True

    async def test_el_silencio_no_dispara_nada(self):
        from asistente_voz.transcripcion.domain.transcripcion import Audio

        repositorio = RepositorioEnMemoria([])
        asistente = AtenderTurno(
            transcriptor=TranscriptorFalso([""]),
            comprensor=ComprensorPorReglas(),
            repositorio=repositorio,
        )
        resultado = await asistente.desde_audio(Audio(contenido=b""))

        assert resultado.decision is None
        assert "No escuché nada" in resultado.mensaje
        assert await repositorio.listar() == []


class TestMedicionDeLatencia:
    async def test_cada_etapa_se_cronometra_por_separado(self, tareas_iniciales):
        asistente, _ = armar(tareas_iniciales)
        resultado = await asistente.desde_texto("qué tengo pendiente")

        desglose = resultado.latencias.como_dict()
        assert desglose["comprension_ms"] >= 0
        assert desglose["decision_ms"] >= 0
        assert desglose["total_ms"] >= desglose["hasta_la_respuesta_ms"]

    async def test_sin_locutor_no_se_cobra_latencia_de_locucion(self, tareas_iniciales):
        asistente, _ = armar(tareas_iniciales)
        resultado = await asistente.desde_texto("qué tengo pendiente")
        assert resultado.latencias.locucion == 0.0
        assert resultado.locucion is None
