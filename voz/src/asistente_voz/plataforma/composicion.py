"""Composition root: el ÚNICO lugar donde se elige la tecnología concreta.

Todo el resto del sistema conoce puertos. Acá se decide que la transcripción la
hace Whisper, que la comprensión la hace Gemini y que las tareas viven en un
backend Express. Cambiar cualquiera de esas decisiones se hace en este archivo
y en ningún otro.

Ese es el examen práctico de si la arquitectura hexagonal está bien hecha:
si cambiar de proveedor de voz obliga a tocar algo fuera de acá, no está bien
hecha. Y es la respuesta directa a la crítica que originó el proyecto — antes
el motor de voz era Chrome y no había forma de cambiarlo ni de medirlo.

DEGRADACIÓN EXPLÍCITA: sin `GOOGLE_API_KEY` se usa el comprensor por reglas en
vez de fallar al arrancar. El asistente anda peor, y lo dice. Nunca se cae.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

from asistente_voz.comprension.domain.puertos import Comprensor
from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.dialogo.domain.politica import Politica
from asistente_voz.locucion.domain.puertos import Locutor
from asistente_voz.tareas.domain.puertos import RepositorioTareas
from asistente_voz.transcripcion.domain.puertos import Transcriptor


@dataclass(frozen=True, slots=True)
class Configuracion:
    """Lo que se lee del entorno. Sin valores secretos por defecto."""

    google_api_key: str | None = None
    backend_url: str = "http://localhost:1111"
    # `base` y no `small`, y el motivo está MEDIDO, no supuesto: sobre los mismos
    # 20 casos, `base` da MEJOR WER que `small` (0,1071 contra 0,1135) corriendo
    # 3,9 veces más rápido (1,72 s contra 6,68 s de mediana). `small` es el único
    # que no llega a tiempo real —0,34×— y por eso queda descartado para voz.
    # La tabla completa está en el README.
    modelo_whisper: str = "base"
    # `gemini-2.5-flash` da 404 para cuentas nuevas; `gemini-3.6-flash` funciona
    # pero su tier gratuito son 20 llamadas POR DÍA, insuficiente para correr un
    # banco de 40 casos una sola vez. Verificado a mano contra la API real, no
    # copiado de documentación. Ver el docstring de `gemini_comprensor.py`.
    modelo_gemini: str = "gemini-flash-lite-latest"
    voz: str = "es-AR-TomasNeural"
    checkpoints_sqlite: str = "checkpoints.sqlite"
    langsmith_activo: bool = False

    @classmethod
    def desde_entorno(cls) -> Configuracion:
        """Lee el entorno usando los defaults declarados arriba.

        Los valores por defecto viven en UN solo lugar: los campos de la clase.
        Repetirlos acá como segundo argumento de `os.environ.get` crearía dos
        fuentes de verdad, y cambiar una sin la otra deja un default fantasma
        que solo aparece según por dónde se construya la configuración.

        `.env` se busca junto a `pyproject.toml` y no en el directorio desde
        donde se corre el proceso: sin `Path(__file__)`, lanzar un script desde
        otra carpeta (o desde `scripts/`, que hace `sys.path.insert` en vez de
        `cd`) hace que `python-dotenv` mire el `.env` equivocado o ninguno, y la
        key queda sin cargar sin ningún error que lo avise.
        `override=False`: una variable YA exportada en el shell (CI, systemd)
        no se pisa con lo que diga el archivo.
        """
        raiz_del_proyecto = Path(__file__).resolve().parents[3]
        load_dotenv(raiz_del_proyecto / ".env", override=False)

        por_defecto = cls()

        def leer(variable: str, actual: str) -> str:
            return os.environ.get(variable, actual)

        return cls(
            google_api_key=os.environ.get("GOOGLE_API_KEY"),
            backend_url=leer("BACKEND_URL", por_defecto.backend_url),
            modelo_whisper=leer("MODELO_WHISPER", por_defecto.modelo_whisper),
            modelo_gemini=leer("MODELO_GEMINI", por_defecto.modelo_gemini),
            voz=leer("VOZ", por_defecto.voz),
            checkpoints_sqlite=leer("CHECKPOINTS_SQLITE", por_defecto.checkpoints_sqlite),
            langsmith_activo=os.environ.get("LANGSMITH_TRACING", "").lower() == "true",
        )


def construir_transcriptor(config: Configuracion) -> Transcriptor:
    from asistente_voz.transcripcion.infrastructure.whisper_local import WhisperLocal

    return WhisperLocal(tamano=config.modelo_whisper)


def construir_comprensor(config: Configuracion) -> tuple[Comprensor, str | None]:
    """Devuelve el comprensor y, si hubo degradación, el motivo.

    Que el motivo VUELVA en vez de quedar en un log es deliberado: la API lo
    expone en `/salud`, así que "el asistente entiende peor de lo normal" es un
    dato consultable y no algo que alguien descubre leyendo stdout.
    """
    if not config.google_api_key:
        return ComprensorPorReglas(), (
            "Falta GOOGLE_API_KEY: se usa el comprensor por reglas. Entiende menos "
            "fraseos. Sacá una gratis en https://aistudio.google.com/apikey"
        )

    try:
        from asistente_voz.comprension.infrastructure.gemini_comprensor import GeminiComprensor

        return GeminiComprensor(modelo=config.modelo_gemini, api_key=config.google_api_key), None
    except Exception as error:
        return ComprensorPorReglas(), f"Gemini no pudo inicializarse ({error}): se usan reglas."


def construir_locutor(config: Configuracion) -> Locutor:
    from asistente_voz.locucion.infrastructure.edge_locutor import EdgeLocutor

    return EdgeLocutor(voz=config.voz)


def construir_repositorio(config: Configuracion, token: str) -> RepositorioTareas:
    from asistente_voz.tareas.infrastructure.repositorio_http import RepositorioHttp

    return RepositorioHttp(base_url=config.backend_url, token=token)


def construir_politica() -> Politica:
    return Politica()
