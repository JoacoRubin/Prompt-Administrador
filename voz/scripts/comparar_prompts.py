"""Mide cuánto mejora el WER al sesgar el decoder de Whisper hacia el voseo.

    uv run python scripts/comparar_prompts.py --casos 12

EL EXPERIMENTO
──────────────
Hipótesis: Whisper convierte el imperativo voseante rioplatense a infinitivo
(«anotá» → «anotar») porque su corpus de español está dominado por variantes
donde el imperativo de vos no existe. Si eso es cierto, darle esas formas como
`initial_prompt` debería bajar el WER.

Se transcribe el MISMO audio con tres condiciones:
  A) sin prompt              — Whisper crudo
  B) con una descripción     — «comandos en español rioplatense»
  C) con ejemplos concretos  — «Anotá comprar leche. Agregá…»

La condición B importa: separa "el prompt ayuda" de "los EJEMPLOS ayudan". Si B
y C empatan, la mejora vino de mencionar el dialecto. Si C le gana a B, la
mejora vino de darle los tokens exactos — que es la hipótesis real.

El audio se sintetiza UNA sola vez y se reutiliza en las tres condiciones: si
cada una usara su propio audio, la diferencia podría venir del audio y no del
prompt.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

for flujo in (sys.stdout, sys.stderr):
    if hasattr(flujo, "reconfigure"):
        flujo.reconfigure(encoding="utf-8")

from asistente_voz.evaluacion.domain.metricas import calcular_wer
from asistente_voz.evaluacion.infrastructure.banco import BANCO
from asistente_voz.locucion.infrastructure.edge_locutor import EdgeLocutor
from asistente_voz.transcripcion.domain.transcripcion import Audio
from asistente_voz.transcripcion.infrastructure.whisper_local import (
    PROMPT_RIOPLATENSE,
    WhisperLocal,
)

CONDICIONES = {
    "A · sin prompt": "",
    "B · descripción": "Comandos cortos para administrar tareas, en español rioplatense.",
    "C · ejemplos": PROMPT_RIOPLATENSE,
}


async def principal() -> int:
    analizador = argparse.ArgumentParser(description="A/B/C de initial_prompt")
    analizador.add_argument("--casos", type=int, default=12)
    analizador.add_argument("--tamano", default="small")
    argumentos = analizador.parse_args()

    # Se priorizan los casos con imperativo voseante, que son los que el sesgo
    # afecta. Medir sobre frases sin voseo diluiría el efecto en el promedio.
    casos = [c for c in BANCO if c.frase[0].isupper()][: argumentos.casos]

    print(f"Sintetizando {len(casos)} frases una sola vez…")
    locutor = EdgeLocutor()
    audios: list[tuple[str, bytes]] = []
    for caso in casos:
        locucion = await locutor.sintetizar(caso.frase)
        audios.append((caso.frase, locucion.audio))

    resultados: dict[str, tuple[float, int]] = {}
    detalle: dict[str, list[tuple[str, str]]] = {}

    for nombre, prompt in CONDICIONES.items():
        print(f"\n▸ {nombre}")
        transcriptor = WhisperLocal(tamano=argumentos.tamano, prompt_inicial=prompt)

        suma = 0.0
        perfectas = 0
        fallos: list[tuple[str, str]] = []

        for frase, audio in audios:
            transcripcion = await transcriptor.transcribir(Audio(contenido=audio, formato="mp3"))
            wer = calcular_wer(frase, transcripcion.texto).wer
            suma += wer
            if wer == 0:
                perfectas += 1
            else:
                fallos.append((frase, transcripcion.texto))
            print(f"    WER {wer:5.2f}  «{frase}»")
            if wer > 0:
                print(f"              oyó «{transcripcion.texto}»")

        resultados[nombre] = (suma / len(audios), perfectas)
        detalle[nombre] = fallos

    print(f"\n{'═' * 68}\nRESULTADO\n{'═' * 68}")
    print(f"{'Condición':<20}{'WER medio':>12}{'Perfectas':>14}{'Δ vs A':>16}")
    print("─" * 68)

    base_wer = resultados["A · sin prompt"][0]
    for nombre, (wer, perfectas) in resultados.items():
        delta = wer - base_wer
        marca = "—" if nombre.startswith("A") else f"{delta:+.4f}"
        print(f"{nombre:<20}{wer:>12.4f}{f'{perfectas}/{len(audios)}':>14}{marca:>16}")

    mejor = min(resultados.items(), key=lambda par: par[1][0])
    if base_wer > 0:
        mejora = (base_wer - mejor[1][0]) / base_wer * 100
        print(f"\nMejor condición: {mejor[0]} — {mejora:.1f}% menos WER que sin prompt.")

    print(
        "\nRecordatorio: audio sintético. El efecto en habla real puede diferir,"
        "\ny el sesgo dialectal probablemente sea MAYOR con acento real."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(principal()))
