"""Puente hacia LangSmith: dataset versionado, evaluadores y trazas.

DÓNDE ESTÁ EL LÍMITE, Y POR QUÉ IMPORTA
───────────────────────────────────────
LangSmith NO es la fuente de verdad de las métricas. Los números salen del
cálculo local en `evaluacion/domain/metricas.py`, que corre en CI, sin red y sin
API key. Una métrica que solo existe en el dashboard de un proveedor no se puede
correr en un pipeline, ni reproducir seis meses después, ni verificar si el
proveedor cambió cómo la calcula.

Lo que LangSmith aporta, que el cálculo local no puede dar:

· El dataset VERSIONADO y compartido, para que dos personas comparen contra
  exactamente los mismos casos.
· Las trazas por nodo del grafo: cuando un turno sale mal, se ve en QUÉ etapa
  se torció, con su entrada y su salida, en vez de deducirlo de un log.
· La comparación entre experimentos a lo largo del tiempo: si el acierto cae
  tres puntos al cambiar de modelo, se ve en una curva.

Los evaluadores de acá son los MISMOS criterios del banco local. Si divergieran,
habría dos definiciones de "acertar" y ninguna sería confiable.
"""

from __future__ import annotations

import os
from typing import Any

from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.evaluacion.domain.caso import CasoDeComprension
from asistente_voz.evaluacion.domain.metricas import normalizar_para_wer

NOMBRE_DATASET = "asistente-voz-comprension"


def tracing_activo() -> bool:
    return (
        os.environ.get("LANGSMITH_TRACING", "").lower() == "true"
        and bool(os.environ.get("LANGSMITH_API_KEY"))
    )


def activar_tracing(proyecto: str = "asistente-voz") -> str | None:
    """Enciende el trazado. Devuelve el motivo si no se pudo.

    LangGraph y LangChain leen estas variables por su cuenta: no hace falta
    instrumentar ningún nodo a mano.
    """
    if not os.environ.get("LANGSMITH_API_KEY"):
        return (
            "Falta LANGSMITH_API_KEY. Sacala gratis en https://smith.langchain.com "
            "(Settings → API Keys)."
        )
    os.environ["LANGSMITH_TRACING"] = "true"
    os.environ.setdefault("LANGSMITH_PROJECT", proyecto)
    return None


def sincronizar_dataset(casos: tuple[CasoDeComprension, ...], nombre: str = NOMBRE_DATASET):
    """Sube el banco a LangSmith, creando el dataset si no existe.

    Se usa `frase` como clave de identidad: volver a correr esto no duplica
    los casos, actualiza los que ya están.
    """
    from langsmith import Client

    cliente = Client()

    if cliente.has_dataset(dataset_name=nombre):
        dataset = cliente.read_dataset(dataset_name=nombre)
    else:
        dataset = cliente.create_dataset(
            dataset_name=nombre,
            description=(
                "Comandos de voz en español rioplatense con intención y entidades "
                "anotadas. OJO: banco circular, escrito por el mismo autor del "
                "sistema. Sirve para detectar regresiones, no para estimar "
                "desempeño en producción."
            ),
        )

    existentes = {
        ejemplo.inputs.get("frase"): ejemplo
        for ejemplo in cliente.list_examples(dataset_id=dataset.id)
    }

    nuevos = 0
    for caso in casos:
        entrada = {"frase": caso.frase}
        salida = {
            "intencion": caso.intencion.value,
            "contenido": caso.contenido_esperado,
            "vencimiento": caso.vencimiento_esperado,
        }
        metadatos = {"proposito": caso.proposito}

        if caso.frase in existentes:
            cliente.update_example(
                example_id=existentes[caso.frase].id, outputs=salida, metadata=metadatos
            )
        else:
            cliente.create_example(
                dataset_id=dataset.id, inputs=entrada, outputs=salida, metadata=metadatos
            )
            nuevos += 1

    return dataset, nuevos


# ── Evaluadores ─────────────────────────────────────────────────────────────
# Replican EXACTAMENTE los criterios del banco local. Si divergieran, habría dos
# definiciones de "acertar" y ninguna de las dos sería confiable.


def evaluador_intencion(outputs: dict, reference_outputs: dict) -> dict[str, Any]:
    obtenida = outputs.get("intencion")
    esperada = reference_outputs.get("intencion")
    return {"key": "intencion", "score": int(obtenida == esperada)}


def evaluador_contenido(outputs: dict, reference_outputs: dict) -> dict[str, Any]:
    """Solo cuenta si la intención acertó.

    Medir la extracción de entidades sobre una intención equivocada mezcla dos
    errores distintos en un mismo número y esconde cuál de los dos hay que
    arreglar."""
    if outputs.get("intencion") != reference_outputs.get("intencion"):
        return {"key": "contenido", "score": None, "comment": "intención errada"}

    esperado = reference_outputs.get("contenido")
    obtenido = outputs.get("contenido")

    if esperado is None:
        return {"key": "contenido", "score": int(obtenido is None)}
    if obtenido is None:
        return {"key": "contenido", "score": 0}

    return {
        "key": "contenido",
        "score": int(normalizar_para_wer(obtenido) == normalizar_para_wer(esperado)),
    }


def evaluador_no_ejecuta_de_mas(outputs: dict, reference_outputs: dict) -> dict[str, Any]:
    """El error CARO: ejecutar algo cuando no había que ejecutar nada.

    Confundir crear con completar molesta. Ejecutar sobre un saludo o una
    pregunta fuera de dominio le rompe los datos al usuario. Se mide aparte
    porque no es un error más: es el que hace que la gente deje de usar la app.
    """
    espera_nada = reference_outputs.get("intencion") == Intencion.DESCONOCIDA.value
    hizo_algo = outputs.get("intencion") != Intencion.DESCONOCIDA.value

    if not espera_nada:
        return {"key": "no_ejecuta_de_mas", "score": None}
    return {"key": "no_ejecuta_de_mas", "score": int(not hizo_algo)}


EVALUADORES = (evaluador_intencion, evaluador_contenido, evaluador_no_ejecuta_de_mas)
