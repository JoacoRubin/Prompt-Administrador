"""Corre el banco contra uno o más comprensores y muestra la comparación.

    uv run python scripts/evaluar_comprension.py              # solo el baseline
    uv run python scripts/evaluar_comprension.py --con-gemini # baseline + Gemini

Sin `GOOGLE_API_KEY` en el entorno, `--con-gemini` avisa y corre solo el
baseline en vez de explotar: el banco tiene que poder correrse siempre.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

# La consola de Windows usa cp1252 por defecto y revienta con las tildes y los
# caracteres de caja. Se fuerza UTF-8 en vez de empobrecer la salida.
for flujo in (sys.stdout, sys.stderr):
    if hasattr(flujo, "reconfigure"):
        flujo.reconfigure(encoding="utf-8")

# Los scripts corren fuera de la API, así que nadie más llamó a `load_dotenv`
# todavía. Sin esto, un `.env` con la key puesta no la vuelca a `os.environ` y
# el chequeo de más abajo dice "falta la key" aunque el archivo esté bien.
from dotenv import load_dotenv  # noqa: E402

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.evaluacion.application.evaluar_comprension import (
    EvaluarComprension,
    ReporteComprension,
)
from asistente_voz.evaluacion.infrastructure.banco import BANCO


def _separador(titulo: str) -> None:
    print(f"\n{'═' * 66}\n{titulo}\n{'═' * 66}")


def _mostrar_fallos(reporte: ReporteComprension, cuantos: int = 8) -> None:
    if not reporte.fallos:
        print("\nSin fallos de intención.")
        return

    print(f"\nFallos de intención ({len(reporte.fallos)}):")
    for fallo in reporte.fallos[:cuantos]:
        print(f'  · "{fallo.frase}"')
        print(f"      esperaba {fallo.esperado}, dio {fallo.obtenido}")
        if fallo.proposito:
            print(f"      el caso cubre: {fallo.proposito}")
    if len(reporte.fallos) > cuantos:
        print(f"  … y {len(reporte.fallos) - cuantos} más.")

    if reporte.fallos_contenido:
        print(f"\nFallos de contenido ({len(reporte.fallos_contenido)}):")
        for fallo in reporte.fallos_contenido[:cuantos]:
            print(f'  · "{fallo.frase}"')
            print(f'      esperaba "{fallo.esperado}", dio "{fallo.obtenido}"')


def _comparar(reportes: list[ReporteComprension]) -> None:
    if len(reportes) < 2:
        return

    _separador("COMPARACIÓN")
    encabezado = f"{'Métrica':<24}" + "".join(f"{r.motor:>20}" for r in reportes)
    print(encabezado)
    print("─" * len(encabezado))

    filas = [
        ("Intención", lambda r: r.intencion.porcentaje),
        ("Contenido", lambda r: r.contenido.porcentaje),
        ("Fecha", lambda r: r.vencimiento.porcentaje),
        ("Latencia mediana", lambda r: f"{r.latencia_mediana_ms:.1f} ms"),
        ("Latencia p95", lambda r: f"{r.latencia_p95_ms:.1f} ms"),
    ]
    for nombre, extraer in filas:
        print(f"{nombre:<24}" + "".join(f"{extraer(r):>20}" for r in reportes))

    baseline, *resto = reportes
    for otro in resto:
        delta = (otro.intencion.tasa - baseline.intencion.tasa) * 100
        costo = otro.latencia_mediana_ms - baseline.latencia_mediana_ms
        print(
            f"\n{otro.motor} vs {baseline.motor}: "
            f"{delta:+.1f} puntos de intención, {costo:+.0f} ms de latencia mediana."
        )


async def principal() -> int:
    analizador = argparse.ArgumentParser(description="Banco de comprensión")
    analizador.add_argument("--con-gemini", action="store_true")
    argumentos = analizador.parse_args()

    print(f"Banco: {len(BANCO)} casos.")

    reportes: list[ReporteComprension] = []

    _separador("BASELINE POR REGLAS  (sin red, sin costo)")
    reporte_reglas = await EvaluarComprension(ComprensorPorReglas()).evaluar(BANCO)
    print(reporte_reglas.como_tabla())
    _mostrar_fallos(reporte_reglas)
    reportes.append(reporte_reglas)

    if argumentos.con_gemini:
        if not os.environ.get("GOOGLE_API_KEY"):
            print(
                "\n⚠  Falta GOOGLE_API_KEY en el entorno. Sacala gratis en "
                "https://aistudio.google.com/apikey y volvé a correr."
            )
        else:
            from asistente_voz.comprension.infrastructure.gemini_comprensor import GeminiComprensor

            _separador("GEMINI")
            reporte_gemini = await EvaluarComprension(GeminiComprensor()).evaluar(BANCO)
            print(reporte_gemini.como_tabla())
            _mostrar_fallos(reporte_gemini)
            reportes.append(reporte_gemini)

    _comparar(reportes)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(principal()))
