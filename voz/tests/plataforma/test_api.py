"""La API contra un backend Node simulado a nivel HTTP.

Se usa `respx` para interceptar las llamadas salientes en vez de sustituir el
repositorio: así el test ejercita `RepositorioHttp` de verdad, incluida la
absorción del sobre inconsistente del backend (hallazgo V-001). Reemplazar el
repositorio por un doble haría pasar el test aunque el cliente HTTP estuviera roto.
"""

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from asistente_voz.plataforma.api import crear_api
from asistente_voz.plataforma.composicion import Configuracion

BACKEND = "http://backend-falso:1111"
AUTORIZACION = {"Authorization": "Bearer token-de-prueba"}

TAREAS_DEL_BACKEND = [
    {"_id": "1", "text": "Preparar la reunión del lunes", "done": False},
    {"_id": "2", "text": "Comprar leche", "done": False},
    {"_id": "3", "text": "Mandar el informe de la reunión", "done": False},
]


@pytest.fixture
def cliente(tmp_path):
    # Sin GOOGLE_API_KEY: la composición degrada al comprensor por reglas,
    # que es justo lo que hace falta para un test sin red ni API key.
    # Cada test recibe su propio archivo de checkpoints: compartirlo haría que
    # el hilo "ana" de un test encuentre lo que dejó pendiente el anterior.
    api = crear_api(
        Configuracion(
            backend_url=BACKEND,
            google_api_key=None,
            checkpoints_sqlite=str(tmp_path / "checkpoints.sqlite"),
        )
    )
    with TestClient(api) as cliente:
        yield cliente


@pytest.fixture
def backend():
    with respx.mock(base_url=BACKEND, assert_all_called=False) as mock:
        # GET /tasks devuelve el sobre {success, data, pageInfo}...
        mock.get("/tasks").mock(
            return_value=httpx.Response(
                200, json={"success": True, "data": TAREAS_DEL_BACKEND,
                           "pageInfo": {"limit": 200, "hasMore": False}}
            )
        )
        # ...pero POST devuelve la tarea CRUDA, sin sobre. Eso es V-001.
        mock.post("/tasks").mock(
            return_value=httpx.Response(
                201, json={"_id": "99", "text": "comprar pan", "done": False}
            )
        )
        yield mock


class TestSalud:
    def test_reporta_los_motores_montados(self, cliente):
        cuerpo = cliente.get("/salud").json()
        assert cuerpo["estado"] == "ok"
        assert cuerpo["comprensor"] == "reglas"
        assert "whisper" in cuerpo["transcriptor"]

    def test_reporta_donde_persiste_las_conversaciones(self, cliente):
        # V-005: el estado ya no vive en un diccionario del proceso.
        assert cliente.get("/salud").json()["persistencia"].startswith("sqlite:")

    def test_expone_la_degradacion_activa_en_vez_de_esconderla(self, cliente):
        cuerpo = cliente.get("/salud").json()
        assert "GOOGLE_API_KEY" in cuerpo["degradacion"]


class TestAutenticacion:
    def test_sin_header_no_se_atiende(self, cliente):
        respuesta = cliente.post("/turno/texto", json={"texto": "anotá algo"})
        assert respuesta.status_code == 401

    def test_con_un_header_mal_formado_tampoco(self, cliente):
        respuesta = cliente.post(
            "/turno/texto", json={"texto": "anotá algo"}, headers={"Authorization": "token-pelado"}
        )
        assert respuesta.status_code == 401


class TestTurnoPorTexto:
    def test_crear_llega_al_backend(self, cliente, backend):
        respuesta = cliente.post(
            "/turno/texto",
            json={"texto": "anotá comprar pan", "con_audio": False},
            headers=AUTORIZACION,
        )
        cuerpo = respuesta.json()

        assert respuesta.status_code == 200
        assert cuerpo["intencion"] == "CREAR_TAREA"
        assert cuerpo["accion"] == "EJECUTAR"
        assert cuerpo["se_ejecuto"] is True
        # Absorbió la tarea cruda sin sobre: V-001 manejado.
        assert "comprar pan" in cuerpo["mensaje"]

    def test_una_referencia_ambigua_devuelve_las_opciones(self, cliente, backend):
        respuesta = cliente.post(
            "/turno/texto",
            json={"texto": "completá la de la reunión", "con_audio": False},
            headers=AUTORIZACION,
        )
        cuerpo = respuesta.json()

        assert cuerpo["accion"] == "ACLARAR"
        assert cuerpo["se_ejecuto"] is False
        assert len(cuerpo["opciones"]) == 2
        assert cuerpo["espera_respuesta"] is True

    def test_texto_vacio_se_rechaza_antes_de_gastar_nada(self, cliente):
        respuesta = cliente.post("/turno/texto", json={"texto": "   "}, headers=AUTORIZACION)
        assert respuesta.status_code == 400

    def test_devuelve_el_desglose_de_latencias(self, cliente, backend):
        cuerpo = cliente.post(
            "/turno/texto",
            json={"texto": "qué tengo pendiente", "con_audio": False},
            headers=AUTORIZACION,
        ).json()

        latencias = cuerpo["latencias"]
        assert "comprension_ms" in latencias
        assert "hasta_la_respuesta_ms" in latencias
        assert latencias["total_ms"] >= 0


class TestHilosDeConversacion:
    def test_el_hilo_recuerda_lo_pendiente_entre_pedidos(self, cliente, backend):
        primero = cliente.post(
            "/turno/texto",
            json={"texto": "borrá la de la leche", "hilo": "ana", "con_audio": False},
            headers=AUTORIZACION,
        ).json()
        assert primero["accion"] == "CONFIRMAR"
        assert primero["espera_respuesta"] is True

        with respx.mock(base_url=BACKEND, assert_all_called=False) as mock:
            mock.get("/tasks").mock(
                return_value=httpx.Response(200, json={"success": True, "data": TAREAS_DEL_BACKEND})
            )
            borrado = mock.delete("/tasks/2").mock(
                return_value=httpx.Response(200, json={"success": True, "data": {"id": "2"}})
            )
            segundo = cliente.post(
                "/turno/texto",
                json={"texto": "dale", "hilo": "ana", "con_audio": False},
                headers=AUTORIZACION,
            ).json()

        assert segundo["se_ejecuto"] is True
        assert borrado.called

    def test_dos_hilos_no_comparten_lo_pendiente(self, cliente, backend):
        cliente.post(
            "/turno/texto",
            json={"texto": "borrá la de la leche", "hilo": "ana", "con_audio": False},
            headers=AUTORIZACION,
        )
        # Beto no preguntó nada: su "dale" no puede disparar el borrado de Ana.
        beto = cliente.post(
            "/turno/texto",
            json={"texto": "dale", "hilo": "beto", "con_audio": False},
            headers=AUTORIZACION,
        ).json()

        assert beto["accion"] == "RECHAZAR"
        assert beto["se_ejecuto"] is False

    def test_se_puede_olvidar_una_conversacion(self, cliente, backend):
        cliente.post(
            "/turno/texto",
            json={"texto": "borrá la de la leche", "hilo": "ana", "con_audio": False},
            headers=AUTORIZACION,
        )
        cliente.delete("/conversacion/ana")

        despues = cliente.post(
            "/turno/texto",
            json={"texto": "dale", "hilo": "ana", "con_audio": False},
            headers=AUTORIZACION,
        ).json()
        assert despues["se_ejecuto"] is False


class TestErroresDelBackend:
    def test_un_backend_caido_contesta_algo_pronunciable_y_no_un_500(self, cliente):
        with respx.mock(base_url=BACKEND, assert_all_called=False) as mock:
            mock.get("/tasks").mock(return_value=httpx.Response(503, json={"error": "sin base"}))
            respuesta = cliente.post(
                "/turno/texto",
                json={"texto": "anotá comprar pan", "con_audio": False},
                headers=AUTORIZACION,
            )

        # El asistente puede fallar, pero nunca con la cara de un stack trace.
        assert respuesta.status_code == 200
        cuerpo = respuesta.json()
        assert cuerpo["se_ejecuto"] is False
        assert "Probá de nuevo" in cuerpo["mensaje"]
