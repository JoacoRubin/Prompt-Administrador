"""El comprensor de Gemini, sin tocar la red.

`_cliente` se reemplaza DESPUÉS de construir el objeto real: construir
`ChatGoogleGenerativeAI` no hace ninguna llamada de red por sí solo, así que
una key falsa alcanza para armar el objeto y mockear su método `ainvoke`.
Ningún test de acá pega contra Gemini de verdad.
"""

from __future__ import annotations

import logging

import pytest

from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.comprension.domain.puertos import ContextoDeComprension
from asistente_voz.comprension.infrastructure.gemini_comprensor import (
    GeminiComprensor,
    _ComandoPropuesto,
)


@pytest.fixture(scope="module")
def comprensor_compartido() -> GeminiComprensor:
    """Un solo `GeminiComprensor` para todo el archivo.

    Construir `ChatGoogleGenerativeAI` cuesta 1,5 a 2,5 segundos por instancia
    —overhead propio del objeto, no de la red, medido con la key ya sin efecto
    y sin trazado— así que crear una por test volvía el archivo entero lento
    sin necesidad: cada test reemplaza `_cliente` de todos modos, y lo único
    que importa de la instancia compartida es que exista.
    """
    return GeminiComprensor(api_key="key-falsa-de-prueba")


@pytest.fixture()
def comprensor(comprensor_compartido: GeminiComprensor) -> GeminiComprensor:
    """Alias corto para no reescribir cada test con el nombre largo."""
    return comprensor_compartido


class _ClienteQueFalla:
    """Simula lo que devuelve un proveedor caído, sin abrir ningún socket."""

    def __init__(self, error: Exception) -> None:
        self._error = error

    async def ainvoke(self, _mensajes):
        raise self._error


class TestDegradacionAntePropuestaVacia:
    async def test_sin_propuesta_degrada_a_desconocida(self, comprensor):
        class _ClienteQueDevuelveNada:
            async def ainvoke(self, _mensajes):
                return None

        comprensor._cliente = _ClienteQueDevuelveNada()

        comando = await comprensor.comprender("anotá comprar leche", ContextoDeComprension())
        assert comando.intencion is Intencion.DESCONOCIDA
        assert comando.transcripcion == "anotá comprar leche"


class TestDegradacionAnteUnaFalla:
    """El comportamiento correcto: degradar sin tumbar al asistente.

    Un proveedor caído no puede impedir que el usuario siga usando el
    asistente. `DESCONOCIDA` la maneja la política pidiendo que se repita.
    """

    @pytest.mark.parametrize(
        "error",
        [
            RuntimeError("404 NOT_FOUND: modelo retirado"),
            TimeoutError("se colgó la conexión"),
            ValueError("cuota agotada"),
        ],
    )
    async def test_cualquier_falla_del_proveedor_degrada_sin_romper(self, comprensor, error):
        comprensor._cliente = _ClienteQueFalla(error)

        comando = await comprensor.comprender("anotá comprar leche", ContextoDeComprension())

        assert comando.intencion is Intencion.DESCONOCIDA
        assert comando.confianza.valor == 0.0
        assert comando.transcripcion == "anotá comprar leche"


class TestVisibilidadDeLaFalla:
    """Regresión directa del bug que costó una noche de diagnóstico.

    El `except Exception` de acá abajo degradaba en TOTAL silencio. La primera
    corrida real contra Gemini dio "15% de acierto" y parecía un problema de
    calidad del modelo. Era un 404 de modelo retirado (`gemini-2.5-flash`),
    tragado en las 40 llamadas del banco sin dejar rastro. Sin loguear la
    excepción no hay forma de distinguir "el modelo se equivocó" de
    "la integración está rota": los dos se ven exactamente igual desde afuera.

    Estos tests no verifican el mensaje EXACTO —eso ataría el test a la
    redacción del log—, verifican que la falla QUEDE VISIBLE en alguna forma
    consultable: nivel WARNING como mínimo, con el tipo de error adentro.
    """

    async def test_la_falla_se_loguea_en_vez_de_desaparecer(self, comprensor, caplog):
        comprensor._cliente = _ClienteQueFalla(RuntimeError("404 NOT_FOUND: modelo retirado"))

        with caplog.at_level(logging.WARNING):
            await comprensor.comprender("anotá comprar leche", ContextoDeComprension())

        assert len(caplog.records) >= 1
        assert caplog.records[0].levelno >= logging.WARNING

    async def test_el_log_dice_que_tipo_de_error_fue(self, comprensor, caplog):
        # Sin el tipo del error, un 404 (modelo retirado) y un 429 (cuota
        # agotada) generan el mismo log genérico, y esos dos problemas se
        # arreglan de formas completamente distintas.
        comprensor._cliente = _ClienteQueFalla(TimeoutError("se colgó la conexión"))

        with caplog.at_level(logging.WARNING):
            await comprensor.comprender("anotá comprar leche", ContextoDeComprension())

        texto_del_log = " ".join(r.getMessage() for r in caplog.records)
        assert "TimeoutError" in texto_del_log

    async def test_una_llamada_exitosa_no_genera_ruido_de_advertencia(self, comprensor, caplog):
        class _ClienteQueFunciona:
            async def ainvoke(self, _mensajes):
                return _ComandoPropuesto(intencion="crear_tarea", titulo="comprar leche", confianza=0.9)

        comprensor._cliente = _ClienteQueFunciona()

        with caplog.at_level(logging.WARNING):
            comando = await comprensor.comprender("anotá comprar leche", ContextoDeComprension())

        assert comando.intencion is Intencion.CREAR_TAREA
        assert not any(r.levelno >= logging.WARNING for r in caplog.records)


class TestTraduccionDeLaPropuesta:
    """Lo que sí llega del modelo se traduce al vocabulario del dominio."""

    async def test_traduce_intencion_titulo_y_confianza(self, comprensor):
        class _Cliente:
            async def ainvoke(self, _mensajes):
                return _ComandoPropuesto(
                    intencion="completar_tarea", referencia="la de la leche", confianza=0.87
                )

        comprensor._cliente = _Cliente()

        comando = await comprensor.comprender("completá la de la leche", ContextoDeComprension())

        assert comando.intencion is Intencion.COMPLETAR_TAREA
        assert comando.entidades.referencia == "la de la leche"
        assert comando.confianza.valor == pytest.approx(0.87)

    async def test_el_nombre_identifica_el_modelo_para_las_metricas(self):
        comprensor = GeminiComprensor(modelo="gemini-flash-lite-latest", api_key="key-falsa")
        assert comprensor.nombre == "gemini:gemini-flash-lite-latest"
