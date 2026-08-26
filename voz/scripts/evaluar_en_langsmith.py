"""Sube el banco a LangSmith y corre un experimento con evaluadores propios.

    export LANGSMITH_API_KEY=...        # gratis en smith.langchain.com
    export GOOGLE_API_KEY=...           # opcional: agrega Gemini a la comparación

    uv run python scripts/evaluar_en_langsmith.py
    uv run python scripts/evaluar_en_langsmith.py --con-gemini

Deja en LangSmith un experimento por motor, comparables entre sí sobre el mismo
dataset versionado. El cálculo local sigue siendo la fuente de verdad de las
métricas: esto agrega el dashboard, las trazas y el historial.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

# Sin esto, un .env con las keys puestas no las vuelca a os.environ y el
# chequeo de más abajo dice "falta la key" aunque el archivo esté bien.
from dotenv import load_dotenv  # noqa: E402

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

for flujo in (sys.stdout, sys.stderr):
    if hasattr(flujo, "reconfigure"):
        flujo.reconfigure(encoding="utf-8")

from asistente_voz.comprension.domain.puertos import ContextoDeComprension
from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.evaluacion.infrastructure.banco import BANCO
from asistente_voz.evaluacion.infrastructure.langsmith import (
    EVALUADORES,
    NOMBRE_DATASET,
    activar_tracing,
    sincronizar_dataset,
)


def envolver(comprensor):
    """Adapta el puerto `Comprensor` a la firma que espera `evaluate`."""

    def objetivo(inputs: dict) -> dict:
        comando = asyncio.run(
            comprensor.comprender(inputs["frase"], ContextoDeComprension())
        )
        return {
            "intencion": comando.intencion.value,
            "contenido": comando.entidades.referencia or comando.entidades.titulo,
            "vencimiento": comando.entidades.vencimiento.texto,
            "confianza": comando.confianza.valor,
        }

    return objetivo


def principal() -> int:
    analizador = argparse.ArgumentParser(description="Experimento en LangSmith")
    analizador.add_argument("--con-gemini", action="store_true")
    argumentos = analizador.parse_args()

    if problema := activar_tracing():
        print(f"⚠  {problema}")
        return 1

    from langsmith import evaluate

    print(f"Sincronizando el dataset «{NOMBRE_DATASET}» con {len(BANCO)} casos…")
    dataset, nuevos = sincronizar_dataset(BANCO)
    print(f"  dataset id: {dataset.id}")
    print(f"  casos nuevos: {nuevos}")

    # Las reglas no tocan la red: paralelizarlas no cuesta nada y no hay cuota
    # que romper. A Gemini se le mide la concurrencia ANTES de fijarla: 4 en
    # paralelo contra el límite de 15/min del tier gratuito disparó el 429
    # seis veces en una corrida de 40 casos e hizo caer el acierto de
    # intención de 95,0% a 82,5% — no porque el modelo entendiera peor, sino
    # porque la mitad de los reintentos degradaban a DESCONOCIDA. Medido, no
    # supuesto: la comparación completa está en el README.
    motores: list[tuple[str, object, int]] = [("reglas", ComprensorPorReglas(), 8)]

    if argumentos.con_gemini:
        if not os.environ.get("GOOGLE_API_KEY"):
            print("\n⚠  Falta GOOGLE_API_KEY: se corre solo el baseline.")
        else:
            from asistente_voz.comprension.infrastructure.gemini_comprensor import GeminiComprensor

            motores.append(("gemini", GeminiComprensor(), 1))

    for nombre, comprensor, concurrencia in motores:
        print(f"\n▸ Experimento: {nombre} (concurrencia={concurrencia})")
        resultados = evaluate(
            envolver(comprensor),
            data=NOMBRE_DATASET,
            evaluators=list(EVALUADORES),
            experiment_prefix=f"comprension-{nombre}",
            metadata={"motor": comprensor.nombre},
            max_concurrency=concurrencia,
        )
        print(f"  {resultados}")

    print(
        "\nListo. Abrí https://smith.langchain.com para comparar los experimentos."
        "\nRecordá: los números de acá salen del MISMO criterio que el banco local."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(principal())
