"""El asistente contra el backend Node DE VERDAD.

Por qué existe además de `tests/plataforma/test_api.py`: aquella suite usa
`respx` para simular las respuestas HTTP, y un simulador solo devuelve lo que
uno cree que el backend devuelve. Esta suite habla con el Express real, con
Mongo real y con JWT real, así que verifica lo que el backend hace de verdad
—incluido el sobre inconsistente del hallazgo V-001, que se descubrió leyendo
el código y acá se confirma en ejecución.

Cómo se corre:

    # terminal 1
    cd backend && node scripts/start-e2e-server.mjs

    # terminal 2
    cd voz && uv run pytest tests/integracion -m integracion -q

Está marcada `integracion` y queda fuera de la suite rápida: si el backend no
está levantado, los tests se saltean con un motivo claro en vez de fallar.
"""

import httpx
import pytest

from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.dialogo.domain.decision import Accion
from asistente_voz.dialogo.domain.estado import EstadoConversacion
from asistente_voz.dialogo.infrastructure.grafo import construir_grafo
from asistente_voz.tareas.infrastructure.repositorio_http import ErrorDelBackend, RepositorioHttp
from asistente_voz.transcripcion.infrastructure.transcriptor_falso import TranscriptorFalso

pytestmark = pytest.mark.integracion

BACKEND = "http://localhost:4700"


def _backend_vivo() -> bool:
    try:
        return httpx.get(f"{BACKEND}/", timeout=2.0).status_code < 500
    except Exception:
        return False


requiere_backend = pytest.mark.skipif(
    not _backend_vivo(),
    reason=f"El backend Node no responde en {BACKEND}. Levantalo con "
    "`node backend/scripts/start-e2e-server.mjs`.",
)


@pytest.fixture
def token() -> str:
    """Un invitado nuevo por test: cada uno arranca con su lista vacía."""
    respuesta = httpx.post(f"{BACKEND}/auth/guest", timeout=10.0)
    respuesta.raise_for_status()
    return respuesta.json()["token"]


@pytest.fixture
async def repositorio(token):
    repo = RepositorioHttp(base_url=BACKEND, token=token)
    yield repo
    await repo.cerrar()


def armar_grafo(repositorio, transcripciones=None):
    return construir_grafo(
        transcriptor=TranscriptorFalso(transcripciones or [""]),
        comprensor=ComprensorPorReglas(),
        repositorio=repositorio,
    )


def entrada(texto: str, conversacion=None) -> dict:
    return {
        "texto": texto,
        "audio": None,
        "conversacion": conversacion or EstadoConversacion.vacio(),
    }


@requiere_backend
class TestRepositorioContraExpressReal:
    async def test_un_invitado_arranca_sin_tareas(self, repositorio):
        assert await repositorio.listar() == []

    async def test_crear_devuelve_la_tarea_con_su_id_de_mongo(self, repositorio):
        creada = await repositorio.crear("comprar leche")
        assert creada.texto == "comprar leche"
        # Mongo devuelve un ObjectId de 24 caracteres hexadecimales.
        assert len(creada.id) == 24
        assert creada.hecha is False

    async def test_lo_creado_aparece_al_listar(self, repositorio):
        await repositorio.crear("comprar leche")
        await repositorio.crear("llamar al dentista")
        textos = [t.texto for t in await repositorio.listar()]
        assert set(textos) == {"comprar leche", "llamar al dentista"}

    async def test_marcar_persiste_en_la_base(self, repositorio):
        creada = await repositorio.crear("comprar leche")
        await repositorio.marcar(creada.id, True)

        # Se relee desde el backend: si solo mirara el valor devuelto, el test
        # pasaría aunque el PATCH no hubiera escrito nada.
        recuperada = next(t for t in await repositorio.listar() if t.id == creada.id)
        assert recuperada.hecha is True

    async def test_eliminar_la_saca_de_verdad(self, repositorio):
        creada = await repositorio.crear("comprar leche")
        await repositorio.eliminar(creada.id)
        assert [t.id for t in await repositorio.listar()] == []

    async def test_el_sobre_inconsistente_del_backend_queda_absorbido(self, repositorio):
        """Confirmación en ejecución del hallazgo V-001.

        `GET /tasks` contesta `{success, data, pageInfo}` y `POST /tasks` contesta
        la tarea cruda sin sobre. El adaptador tiene que devolver el mismo tipo
        de dominio en los dos casos.
        """
        creada = await repositorio.crear("comprar leche")
        listada = next(t for t in await repositorio.listar() if t.id == creada.id)
        assert creada == listada


@requiere_backend
class TestAislamientoEntreUsuarios:
    async def test_un_usuario_no_ve_las_tareas_de_otro(self):
        """El backend filtra por `userId`. Si no lo hiciera, el asistente de una
        persona podría completar o borrar la tarea de otra."""
        primero = httpx.post(f"{BACKEND}/auth/guest", timeout=10.0).json()["token"]
        segundo = httpx.post(f"{BACKEND}/auth/guest", timeout=10.0).json()["token"]

        repo_a = RepositorioHttp(base_url=BACKEND, token=primero)
        repo_b = RepositorioHttp(base_url=BACKEND, token=segundo)
        try:
            await repo_a.crear("la tarea de A")
            assert await repo_b.listar() == []
        finally:
            await repo_a.cerrar()
            await repo_b.cerrar()

    async def test_un_token_invalido_no_pasa(self):
        repo = RepositorioHttp(base_url=BACKEND, token="esto-no-es-un-jwt")
        try:
            with pytest.raises(ErrorDelBackend):
                await repo.listar()
        finally:
            await repo.cerrar()


@requiere_backend
class TestCadenaCompletaContraElBackendReal:
    async def test_crear_por_voz_escribe_en_mongo(self, repositorio):
        grafo = armar_grafo(repositorio)
        await grafo.ainvoke(entrada("anotá comprar pan"))

        assert [t.texto for t in await repositorio.listar()] == ["comprar pan"]

    async def test_completar_por_referencia_difusa_contra_datos_reales(self, repositorio):
        await repositorio.crear("Preparar la reunión del lunes")
        creada = await repositorio.crear("Comprar leche")

        grafo = armar_grafo(repositorio)
        resultado = await grafo.ainvoke(entrada("completá la de la leche"))

        assert resultado["decision"].accion is Accion.EJECUTAR
        recuperada = next(t for t in await repositorio.listar() if t.id == creada.id)
        assert recuperada.hecha is True

    async def test_la_ambiguedad_se_detecta_sobre_tareas_reales(self, repositorio):
        await repositorio.crear("Preparar la reunión del lunes")
        await repositorio.crear("Mandar el informe de la reunión")

        grafo = armar_grafo(repositorio)
        resultado = await grafo.ainvoke(entrada("completá la de la reunión"))

        assert resultado["decision"].accion is Accion.ACLARAR
        assert len(resultado["decision"].opciones) == 2
        # Nada se tocó mientras no se sepa cuál.
        assert all(not t.hecha for t in await repositorio.listar())

    async def test_borrar_confirma_y_recien_despues_borra(self, repositorio):
        await repositorio.crear("Comprar leche")
        grafo = armar_grafo(repositorio)

        pregunta = await grafo.ainvoke(entrada("borrá la de la leche"))
        assert pregunta["decision"].accion is Accion.CONFIRMAR
        assert len(await repositorio.listar()) == 1  # todavía está

        respuesta = await grafo.ainvoke(
            entrada("dale", conversacion=pregunta["conversacion"])
        )
        assert respuesta["decision"].accion is Accion.EJECUTAR
        assert await repositorio.listar() == []

    async def test_listar_lee_lo_que_hay_en_mongo(self, repositorio):
        await repositorio.crear("Comprar leche")
        await repositorio.crear("Llamar al dentista")

        grafo = armar_grafo(repositorio)
        resultado = await grafo.ainvoke(entrada("qué tengo pendiente"))

        assert "2 tareas pendientes" in resultado["mensaje"]

    async def test_el_texto_vacio_del_backend_se_rechaza_antes_de_llegar(self, repositorio):
        """El backend valida que el texto no quede vacío al recortar (F1-006).

        El asistente no debería llegar nunca a mandarle una cadena vacía: la
        política lo corta antes pidiendo aclaración."""
        grafo = armar_grafo(repositorio)
        resultado = await grafo.ainvoke(entrada("anotá"))

        assert resultado["decision"].accion is Accion.ACLARAR
        assert await repositorio.listar() == []
