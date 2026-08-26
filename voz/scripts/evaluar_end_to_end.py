"""Mide lo único que le importa al usuario: si el comando terminó bien.

    uv run python scripts/evaluar_end_to_end.py --casos 20

POR QUÉ ESTE BANCO EXISTE, Y POR QUÉ ES EL QUE VALE
───────────────────────────────────────────────────
El WER mide palabras. El usuario no pide palabras: pide que se complete una
tarea. Y esas dos cosas se desacoplan más de lo que parece.

Caso real medido en este mismo banco:

    dijo   «Completá la de la reunión»
    oyó    «Completala de la reunión»      ← WER 0.40, un error grande
    hizo   completar la tarea correcta      ← éxito total

Whisper fusionó el artículo como enclítico, que es un error gramaticalmente
serio. Pero el detector de verbos encuentra «completa» como subcadena de
«completala», el resto queda «la de la reunión», y el emparejador da con la
tarea. La cadena ABSORBIÓ el error.

Al revés también pasa: un WER bajísimo con una palabra clave equivocada puede
hacer que se complete la tarea que no era. Ese error es invisible para el WER y
es el único que le rompe los datos al usuario.

Conclusión operativa: **el WER sirve para elegir modelo de STT; la tasa de éxito
de tarea sirve para decidir si el producto está listo.** Se reportan las dos, y
la brecha entre ambas es la medida de cuánto tolera el sistema a su propio
reconocimiento.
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

from asistente_voz.comprension.domain.puertos import ContextoDeComprension
from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.evaluacion.domain.metricas import Conteo, calcular_wer
from asistente_voz.evaluacion.infrastructure.banco import BANCO
from asistente_voz.locucion.infrastructure.edge_locutor import EdgeLocutor
from asistente_voz.transcripcion.domain.transcripcion import Audio
from asistente_voz.transcripcion.infrastructure.whisper_local import WhisperLocal


async def principal() -> int:
    analizador = argparse.ArgumentParser(description="Banco end-to-end: audio → comando")
    analizador.add_argument("--casos", type=int, default=len(BANCO))
    analizador.add_argument("--tamano", default="small")
    analizador.add_argument("--sin-prompt", action="store_true",
                            help="apaga el sesgo hacia el voseo, para comparar")
    argumentos = analizador.parse_args()

    casos = BANCO[: argumentos.casos]
    locutor = EdgeLocutor()
    transcriptor = WhisperLocal(
        tamano=argumentos.tamano,
        prompt_inicial="" if argumentos.sin_prompt else None,
    )
    comprensor = ComprensorPorReglas()

    condicion = "sin prompt de voseo" if argumentos.sin_prompt else "con prompt de voseo"
    print(f"Banco end-to-end: {len(casos)} casos · whisper-{argumentos.tamano} · {condicion}")
    print("audio sintetizado ─▶ transcripción ─▶ comprensión ─▶ comparación\n")

    suma_wer = 0.0
    intencion = Conteo()
    contenido = Conteo()
    # Los que salieron bien A PESAR de un error de transcripción. Es la medida
    # de cuánto tolera la cadena a su propio reconocimiento.
    absorbidos: list[tuple[str, str, float]] = []
    # Lo contrario: transcripción casi perfecta y la tarea igual salió mal.
    traicioneros: list[tuple[str, str, str, str]] = []

    for indice, caso in enumerate(casos, start=1):
        locucion = await locutor.sintetizar(caso.frase)
        transcripcion = await transcriptor.transcribir(
            Audio(contenido=locucion.audio, formato="mp3")
        )

        wer = calcular_wer(caso.frase, transcripcion.texto).wer
        suma_wer += wer

        comando = await comprensor.comprender(transcripcion.texto, ContextoDeComprension())

        acerto_intencion = caso.acerto_intencion(comando)
        intencion = intencion.mas(acerto_intencion)

        acerto_contenido = False
        if acerto_intencion:
            acerto_contenido = caso.acerto_contenido(comando)
            contenido = contenido.mas(acerto_contenido)

        exito = acerto_intencion and (acerto_contenido or not acerto_intencion)

        if wer > 0 and exito:
            absorbidos.append((caso.frase, transcripcion.texto, wer))
        if wer < 0.2 and not acerto_intencion:
            traicioneros.append(
                (caso.frase, transcripcion.texto, caso.intencion.name, comando.intencion.name)
            )

        marca = "✓" if exito else "✗"
        print(f"  {marca} [{indice:>2}/{len(casos)}] WER {wer:4.2f} · «{caso.frase}»")
        if wer > 0:
            print(f"          oyó «{transcripcion.texto}»")
        if not exito:
            print(f"          esperaba {caso.intencion.name}, dio {comando.intencion.name}")

    wer_medio = suma_wer / len(casos)

    print(f"\n{'═' * 70}\nRESULTADO END-TO-END\n{'═' * 70}")
    print(f"WER medio                   : {wer_medio:.4f}")
    print(f"Éxito de intención          : {intencion.porcentaje}  ({intencion.aciertos}/{intencion.total})")
    print(f"Éxito de contenido          : {contenido.porcentaje}  ({contenido.aciertos}/{contenido.total})")
    print(f"Errores de STT absorbidos   : {len(absorbidos)}")

    if absorbidos:
        print("\n▸ La cadena absorbió estos errores de transcripción:")
        for dicho, oido, wer in sorted(absorbidos, key=lambda t: -t[2])[:6]:
            print(f'    WER {wer:.2f}  dijo «{dicho}»')
            print(f'              oyó «{oido}»  → tarea correcta igual')

    if traicioneros:
        print("\n▸ TRANSCRIPCIÓN BUENA Y TAREA MAL (los peores, invisibles para el WER):")
        for dicho, oido, esperada, obtenida in traicioneros:
            print(f'    dijo «{dicho}» / oyó «{oido}»')
            print(f"         esperaba {esperada}, dio {obtenida}")
    else:
        print("\n▸ Ningún caso con transcripción buena y tarea mal.")

    brecha = intencion.tasa - (1 - wer_medio)
    print(
        f"\nBrecha éxito−(1−WER): {brecha:+.3f}. "
        f"Positiva significa que la cadena rinde MEJOR de lo que su WER sugiere."
    )
    print("\n⚠  Audio sintético. Los números son un piso optimista.")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(principal()))
