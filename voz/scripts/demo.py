"""Demo interactivo: conversar con el asistente desde la terminal.

    uv run python scripts/demo.py                    # texto, sin backend real
    uv run python scripts/demo.py --hablar           # además sintetiza la respuesta
    uv run python scripts/demo.py --backend http://localhost:1111 --token JWT

Sin `--backend` usa un repositorio en memoria con tareas de ejemplo: sirve para
mostrar la cadena completa sin levantar Mongo ni el servidor Node.

Muestra el desglose por etapa de cada turno, que es lo que importa mirar en un
asistente de voz: un total de dos segundos no dice si hay que optimizar el
reconocimiento, el modelo o la síntesis.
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

from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.dialogo.application.atender_turno import AtenderTurno
from asistente_voz.dialogo.domain.estado import EstadoConversacion
from asistente_voz.plataforma.composicion import Configuracion, construir_comprensor
from asistente_voz.tareas.domain.tarea import Tarea
from asistente_voz.tareas.infrastructure.repositorio_en_memoria import RepositorioEnMemoria

TAREAS_DE_EJEMPLO = [
    Tarea(id="1", texto="Preparar la reunión del lunes", hecha=False),
    Tarea(id="2", texto="Comprar leche", hecha=False),
    Tarea(id="3", texto="Mandar el informe de la reunión", hecha=False),
    Tarea(id="4", texto="Turno con el dentista", hecha=True),
]

SUGERENCIAS = [
    "anotá comprar pan para mañana",
    "qué tengo pendiente",
    "completá la de la reunión      ← ambigua: va a preguntar",
    "borrá la de la leche           ← irreversible: va a confirmar",
    "dale                           ← confirma lo anterior",
]

ICONO = {
    "EJECUTAR": "✓",
    "CONFIRMAR": "?",
    "ACLARAR": "…",
    "RECHAZAR": "✗",
}


class TranscriptorDeConsola:
    """El teclado hace de reconocimiento de voz."""

    @property
    def nombre(self) -> str:
        return "consola"

    async def transcribir(self, audio):  # pragma: no cover - no se usa en modo texto
        raise NotImplementedError


async def principal() -> int:
    analizador = argparse.ArgumentParser(description="Demo del asistente")
    analizador.add_argument("--backend", help="URL del backend Node")
    analizador.add_argument("--token", help="JWT del backend")
    analizador.add_argument("--hablar", action="store_true", help="sintetizar la respuesta")
    argumentos = analizador.parse_args()

    config = Configuracion.desde_entorno()
    comprensor, degradacion = construir_comprensor(config)

    if argumentos.backend and argumentos.token:
        from asistente_voz.tareas.infrastructure.repositorio_http import RepositorioHttp

        repositorio = RepositorioHttp(base_url=argumentos.backend, token=argumentos.token)
        origen = argumentos.backend
    else:
        repositorio = RepositorioEnMemoria(list(TAREAS_DE_EJEMPLO))
        origen = "memoria (4 tareas de ejemplo)"

    locutor = None
    if argumentos.hablar:
        from asistente_voz.locucion.infrastructure.edge_locutor import EdgeLocutor

        locutor = EdgeLocutor()

    asistente = AtenderTurno(
        transcriptor=TranscriptorDeConsola(),
        comprensor=comprensor,
        repositorio=repositorio,
        locutor=locutor,
    )

    print("╔" + "═" * 64 + "╗")
    print("║" + "  ASISTENTE DE VOZ — demo".ljust(64) + "║")
    print("╚" + "═" * 64 + "╝")
    print(f"  comprensor : {comprensor.nombre}")
    print(f"  tareas     : {origen}")
    print(f"  locución   : {locutor.nombre if locutor else 'apagada (--hablar para activarla)'}")
    if degradacion:
        print(f"\n  ⚠  {degradacion}")

    print("\n  Probá con:")
    for sugerencia in SUGERENCIAS:
        print(f"    · {sugerencia}")
    print("\n  Enter vacío o 'salir' para terminar.\n")

    estado = EstadoConversacion.vacio()

    while True:
        try:
            entrada = input("  vos ▸ ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break

        if not entrada or entrada.lower() in {"salir", "chau", "exit"}:
            break

        resultado = await asistente.desde_texto(entrada, estado)
        estado = resultado.estado

        decision = resultado.decision
        marca = ICONO.get(decision.accion.name, "·") if decision else "·"

        print(f"  bot {marca} {resultado.mensaje}")

        if decision:
            detalle = (
                f"      [{decision.accion.name.lower()}] "
                f"intención={decision.comando.intencion.name.lower()} "
                f"confianza={decision.comando.confianza.valor:.2f}"
            )
            if decision.objetivo:
                detalle += f' objetivo="{decision.objetivo.texto}"'
            print(detalle)

        latencias = resultado.latencias
        print(
            f"      comprensión {latencias.comprension:.1f}ms · "
            f"decisión {latencias.decision:.1f}ms · "
            f"ejecución {latencias.ejecucion:.1f}ms · "
            f"hasta la respuesta {latencias.hasta_la_respuesta:.1f}ms"
        )

        if resultado.locucion and not resultado.locucion.esta_vacia:
            archivo = Path("respuesta.mp3")
            archivo.write_bytes(resultado.locucion.audio)
            print(f"      audio → {archivo} ({latencias.locucion:.0f}ms)")

        print()

    print("  Listo. Chau.\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(principal()))
