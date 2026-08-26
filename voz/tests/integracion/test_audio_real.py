"""La cadena de voz COMPLETA, con audio de verdad y backend de verdad.

    audio sintetizado ─▶ Whisper ─▶ comprensión ─▶ política ─▶ Express ─▶ Mongo

Es el único test donde no hay ningún doble: el audio son bytes de MP3 reales,
el reconocimiento es un modelo cargado en memoria, y la tarea termina escrita
en una base. Si esto pasa, la cadena existe.

Usa `whisper-tiny` a propósito: es 7,6× más rápido que `small` y acá interesa
verificar que la cadena está conectada, no medir calidad — para eso están los
bancos de `scripts/`.
"""

import httpx
import pytest
from fastapi.testclient import TestClient

from asistente_voz.locucion.infrastructure.edge_locutor import EdgeLocutor
from asistente_voz.plataforma.api import crear_api
from asistente_voz.plataforma.composicion import Configuracion

pytestmark = pytest.mark.integracion

BACKEND = "http://localhost:4700"


def _backend_vivo() -> bool:
    try:
        return httpx.get(f"{BACKEND}/", timeout=2.0).status_code < 500
    except Exception:
        return False


requiere_backend = pytest.mark.skipif(
    not _backend_vivo(),
    reason=f"El backend Node no responde en {BACKEND}.",
)


@pytest.fixture
def token() -> str:
    respuesta = httpx.post(f"{BACKEND}/auth/guest", timeout=10.0)
    respuesta.raise_for_status()
    return respuesta.json()["token"]


@pytest.fixture
def cliente(tmp_path):
    api = crear_api(
        Configuracion(
            backend_url=BACKEND,
            google_api_key=None,
            modelo_whisper="tiny",
            checkpoints_sqlite=str(tmp_path / "checkpoints.sqlite"),
        )
    )
    with TestClient(api) as cliente:
        yield cliente


@pytest.fixture(scope="module")
def sintetizar():
    """Genera el audio una sola vez por frase y lo cachea.

    Sintetizar es una llamada de red: repetirla en cada test haría la suite más
    lenta y más frágil sin verificar nada nuevo.
    """
    import asyncio

    cache: dict[str, bytes] = {}
    locutor = EdgeLocutor()

    def generar(frase: str) -> bytes:
        if frase not in cache:
            cache[frase] = asyncio.run(locutor.sintetizar(frase)).audio
        return cache[frase]

    return generar


def enviar(cliente, token, audio: bytes, hilo: str = "default"):
    return cliente.post(
        "/turno/audio",
        files={"archivo": ("comando.mp3", audio, "audio/mpeg")},
        data={"hilo": hilo},
        headers={"Authorization": f"Bearer {token}"},
    )


@requiere_backend
class TestCadenaDeVozCompleta:
    def test_hablar_crea_la_tarea_en_mongo(self, cliente, token, sintetizar):
        respuesta = enviar(cliente, token, sintetizar("Anotá comprar leche"))
        assert respuesta.status_code == 200

        cuerpo = respuesta.json()
        assert cuerpo["intencion"] == "CREAR_TAREA"
        assert cuerpo["se_ejecuto"] is True

        # Se verifica contra el backend, no contra la respuesta del asistente:
        # el asistente podría decir que anotó sin haber escrito nada.
        tareas = httpx.get(
            f"{BACKEND}/tasks", headers={"Authorization": f"Bearer {token}"}, timeout=10.0
        ).json()["data"]
        assert any("leche" in t["text"].lower() for t in tareas)

    def test_devuelve_la_respuesta_hablada(self, cliente, token, sintetizar):
        cuerpo = enviar(cliente, token, sintetizar("Anotá comprar pan")).json()

        # El asistente contesta HABLANDO: sin esto es una interfaz de voz a
        # medias, que escucha pero obliga a mirar la pantalla.
        assert cuerpo["audio_respuesta_base64"]
        import base64

        audio = base64.b64decode(cuerpo["audio_respuesta_base64"])
        assert len(audio) > 1000
        assert audio[:3] == b"ID3" or audio[0] == 0xFF  # cabecera de MP3

    def test_reporta_la_latencia_de_cada_etapa(self, cliente, token, sintetizar):
        cuerpo = enviar(cliente, token, sintetizar("Qué tengo pendiente")).json()

        latencias = cuerpo["latencias"]
        assert latencias["transcripcion_ms"] > 0  # Whisper corrió de verdad
        assert latencias["comprension_ms"] >= 0
        assert latencias["total_ms"] >= latencias["hasta_la_respuesta_ms"]

    def test_transcribe_lo_que_se_dijo(self, cliente, token, sintetizar):
        cuerpo = enviar(cliente, token, sintetizar("Anotá comprar leche")).json()
        # No se exige coincidencia exacta: whisper-tiny convierte el imperativo
        # voseante a infinitivo, que es el sesgo dialectal documentado. Lo que
        # importa es que el contenido llegó.
        assert "leche" in cuerpo["transcripcion"].lower()

    def test_un_audio_vacio_se_rechaza(self, cliente, token):
        assert enviar(cliente, token, b"").status_code == 400

    def test_sin_token_no_transcribe_nada(self, cliente, sintetizar):
        respuesta = cliente.post(
            "/turno/audio",
            files={"archivo": ("c.mp3", sintetizar("Anotá comprar leche"), "audio/mpeg")},
        )
        assert respuesta.status_code == 401


@requiere_backend
class TestConversacionHabladaDeVariosTurnos:
    def test_borrar_por_voz_confirma_antes_de_borrar(self, cliente, token, sintetizar):
        """Dos turnos hablados, con la confirmación persistida en SQLite entre
        medio. Es el caso que prueba que la memoria conversacional funciona
        sobre la cadena real y no solo en los tests con dobles."""
        cabeceras = {"Authorization": f"Bearer {token}"}
        httpx.post(
            f"{BACKEND}/tasks", json={"text": "Comprar leche"}, headers=cabeceras, timeout=10.0
        ).raise_for_status()

        pregunta = enviar(cliente, token, sintetizar("Borrá la de la leche"), hilo="hablado").json()
        assert pregunta["accion"] == "CONFIRMAR"
        assert pregunta["espera_respuesta"] is True

        quedan = httpx.get(f"{BACKEND}/tasks", headers=cabeceras, timeout=10.0).json()["data"]
        assert len(quedan) == 1  # preguntar no es hacer

        respuesta = enviar(cliente, token, sintetizar("Dale"), hilo="hablado").json()
        assert respuesta["se_ejecuto"] is True

        quedan = httpx.get(f"{BACKEND}/tasks", headers=cabeceras, timeout=10.0).json()["data"]
        assert quedan == []

    def test_hilos_distintos_no_comparten_lo_pendiente(self, cliente, token, sintetizar):
        cabeceras = {"Authorization": f"Bearer {token}"}
        httpx.post(
            f"{BACKEND}/tasks", json={"text": "Comprar leche"}, headers=cabeceras, timeout=10.0
        ).raise_for_status()

        enviar(cliente, token, sintetizar("Borrá la de la leche"), hilo="ana")
        otro = enviar(cliente, token, sintetizar("Dale"), hilo="beto").json()

        # Beto no preguntó nada: su "dale" no puede completar el borrado de Ana.
        assert otro["se_ejecuto"] is False
        quedan = httpx.get(f"{BACKEND}/tasks", headers=cabeceras, timeout=10.0).json()["data"]
        assert len(quedan) == 1
