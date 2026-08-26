"""Mide el WER de Whisper local sobre los comandos del banco.

    uv run python scripts/evaluar_transcripcion.py
    uv run python scripts/evaluar_transcripcion.py --tamano base --casos 15

CÓMO SE GENERA EL AUDIO, Y POR QUÉ ESO IMPORTA
──────────────────────────────────────────────
Las frases se sintetizan con edge-tts y después se transcriben con Whisper.
Es un ida y vuelta TTS → STT.

Eso hace que el WER que sale de acá sea OPTIMISTA, y por un margen que no es
chico. El audio sintético no tiene ruido de fondo, ni celular en la calle, ni
gente hablando al lado, ni acento variable, ni alguien comiéndose el final de
las palabras. Es la condición más fácil posible.

Sirve para dos cosas legítimas:
  · detectar regresiones al cambiar de modelo o de parámetros;
  · comparar tamaños de modelo entre sí, con la misma vara.

NO sirve para prometerle a nadie un WER de producción. Para eso hacen falta
grabaciones reales, de varias personas, en condiciones reales. Está anotado
como hallazgo abierto en el README.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

for flujo in (sys.stdout, sys.stderr):
    if hasattr(flujo, "reconfigure"):
        flujo.reconfigure(encoding="utf-8")

from asistente_voz.evaluacion.domain.metricas import calcular_wer
from asistente_voz.evaluacion.infrastructure.banco import BANCO
from asistente_voz.locucion.infrastructure.edge_locutor import EdgeLocutor
from asistente_voz.transcripcion.domain.transcripcion import Audio
from asistente_voz.transcripcion.infrastructure.whisper_local import WhisperLocal


async def principal() -> int:
    analizador = argparse.ArgumentParser(description="WER de Whisper local")
    analizador.add_argument("--tamano", default="small", help="tiny, base, small, medium")
    analizador.add_argument("--casos", type=int, default=len(BANCO))
    argumentos = analizador.parse_args()

    casos = BANCO[: argumentos.casos]
    locutor = EdgeLocutor()
    transcriptor = WhisperLocal(tamano=argumentos.tamano)

    print(f"Banco: {len(casos)} frases. Modelo: whisper-{argumentos.tamano} (CPU, int8).")
    print("Sintetizando el audio con edge-tts y transcribiéndolo de vuelta.\n")

    total_wer = 0.0
    total_sustituciones = total_inserciones = total_borrados = 0
    latencias: list[float] = []
    factores: list[float] = []
    peores: list[tuple[float, str, str]] = []
    perfectas = 0

    carpeta = Path(tempfile.mkdtemp(prefix="wer_"))

    for indice, caso in enumerate(casos, start=1):
        locucion = await locutor.sintetizar(caso.frase)
        archivo = carpeta / f"{indice:03d}.mp3"
        archivo.write_bytes(locucion.audio)

        transcripcion = await transcriptor.transcribir(
            Audio(contenido=locucion.audio, formato="mp3")
        )

        resultado = calcular_wer(caso.frase, transcripcion.texto)
        total_wer += resultado.wer
        total_sustituciones += resultado.sustituciones
        total_inserciones += resultado.inserciones
        total_borrados += resultado.borrados
        latencias.append(transcripcion.latencia_ms)
        factores.append(transcripcion.factor_tiempo_real)

        if resultado.wer == 0.0:
            perfectas += 1
        else:
            peores.append((resultado.wer, caso.frase, transcripcion.texto))

        marca = "·" if resultado.wer == 0 else "✗"
        print(f"  {marca} [{indice:>2}/{len(casos)}] WER {resultado.wer:5.2f}  «{caso.frase}»")
        if resultado.wer > 0:
            print(f"        oyó: «{transcripcion.texto}»")

    print(f"\n{'═' * 66}\nRESULTADO — whisper-{argumentos.tamano}\n{'═' * 66}")
    print(f"WER promedio          : {total_wer / len(casos):.4f}")
    print(f"Frases perfectas      : {perfectas}/{len(casos)} ({perfectas / len(casos) * 100:.1f}%)")
    print(f"Sustituciones         : {total_sustituciones}")
    print(f"Inserciones           : {total_inserciones}")
    print(f"Borrados              : {total_borrados}")
    print(f"Latencia mediana      : {sorted(latencias)[len(latencias) // 2]:.0f} ms")
    print(f"Factor de tiempo real : {sum(factores) / len(factores):.2f}x")

    if peores:
        print("\nPeores casos:")
        for wer, dicho, oido in sorted(peores, reverse=True)[:6]:
            print(f"  WER {wer:.2f}  dijo «{dicho}»")
            print(f"            oyó «{oido}»")

    print(
        "\n⚠  Audio SINTÉTICO: sin ruido, sin acento variable, articulación perfecta."
        "\n   Este WER es un piso optimista, no una promesa de producción."
    )
    print(f"\nAudio guardado en: {carpeta}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(principal()))
