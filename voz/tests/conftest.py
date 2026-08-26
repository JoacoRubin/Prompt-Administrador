"""Aislamiento de la suite de tests contra lo que diga el `.env` del developer.

HALLAZGO QUE MOTIVA ESTE ARCHIVO
─────────────────────────────────
`test_composicion.py` llama a `Configuracion.desde_entorno()`, que ejecuta
`load_dotenv()`. Eso vuelca `LANGSMITH_TRACING=true` y `LANGSMITH_API_KEY` a
`os.environ` — y una vez ahí, quedan puestas para el RESTO del proceso de
pytest, porque todos los archivos de test corren en el mismo intérprete.

Los tests de `test_gemini_comprensor.py` mockean `_cliente` después de
construir `GeminiComprensor`, así que su propia llamada nunca toca la red. Pero
LangChain instrumenta la CONSTRUCCIÓN de sus objetos para las trazas si detecta
esas variables en el entorno, no solo la llamada — y con una key de LangSmith
real puesta en `.env`, cada test pasó de instantáneo a tardar ~3 segundos por
la ida y vuelta de red, silenciosamente, sin que el test lo pidiera.

Esto rompe la garantía de "sin red" que la suite rápida promete. Un `.env` con
keys reales —que es exactamente lo que un developer que avanzó el proyecto
tiene puesto— no debería poder volver lenta ni dependiente de la red a la
parte de la suite que se anuncia como no.

POR QUÉ ES UNA FIXTURE Y NO CÓDIGO A NIVEL DE MÓDULO: limpiar una sola vez al
importar este archivo no alcanza. `Configuracion.desde_entorno()` vuelve a
llamar a `load_dotenv()` en mitad de la sesión, y como esa llamada usa
`override=False`, encuentra las variables ausentes y las repone desde el
archivo. Sin repetir la limpieza antes de CADA test, el primero que toque
`Configuracion` contamina a todos los que corren después.

Si algún día una suite de integración necesita trazas de verdad, se activa a
propósito con `monkeypatch` en ese test puntual, no heredando lo que haya en
el entorno del developer.
"""

import os

import pytest

_VARIABLES_DE_TRAZADO = ("LANGSMITH_TRACING", "LANGSMITH_API_KEY", "LANGCHAIN_TRACING_V2")


@pytest.fixture(autouse=True)
def _sin_trazado_por_defecto():
    guardadas = {v: os.environ.pop(v, None) for v in _VARIABLES_DE_TRAZADO}
    yield
    for variable, valor in guardadas.items():
        if valor is not None:
            os.environ[variable] = valor
        else:
            os.environ.pop(variable, None)
