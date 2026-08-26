"""Levanta el backend Node real y corre la suite de integración contra él.

    uv run python scripts/probar_integracion.py
    uv run python scripts/probar_integracion.py --solo-audio

Hace todo el ciclo: arranca Express con una MongoDB en memoria, espera a que
conteste, corre los tests y apaga todo. Sin dobles: Express real, Mongo real,
JWT real, Whisper real, audio real.

POR QUÉ NO ALCANZA CON `start-e2e-server.mjs` TAL CUAL
─────────────────────────────────────────────────────
Ese script sube `AUTH_RATE_LIMIT_MAX` y `TASK_WRITE_RATE_LIMIT_MAX` a 100000
para que la suite no se autobloquee, pero se olvida del tercer límite:
`GUEST_RATE_LIMIT_MAX`, que por defecto son 10 por hora.

No rompe la suite Playwright del repo porque esa usa registro y login. Sí rompe
cualquier suite que ejercite el flujo de INVITADO — que es el "probá sin
registrarte" de la app, o sea el camino más usado. Acá se levanta también ese
límite. Está anotado como V-006 en el README.
"""

from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import httpx

for flujo in (sys.stdout, sys.stderr):
    if hasattr(flujo, "reconfigure"):
        flujo.reconfigure(encoding="utf-8")

def _node() -> str:
    """Ruta absoluta a node. En Windows, `Popen` sin shell no resuelve `.cmd`
    ni consulta el PATH igual que la consola."""
    import shutil
    return shutil.which("node") or "node"


RAIZ = Path(__file__).resolve().parent.parent.parent
BACKEND = RAIZ / "backend"
PUERTO = 4700
URL = f"http://localhost:{PUERTO}"


def esperar_al_backend(segundos: int = 90) -> bool:
    limite = time.time() + segundos
    while time.time() < limite:
        try:
            if httpx.get(f"{URL}/", timeout=2.0).json().get("database") == "connected":
                return True
        except Exception:
            pass
        time.sleep(1.5)
    return False


def principal() -> int:
    analizador = argparse.ArgumentParser(description="Suite de integración")
    analizador.add_argument("--solo-audio", action="store_true")
    analizador.add_argument("--mantener", action="store_true",
                            help="deja el backend levantado al terminar")
    argumentos = analizador.parse_args()

    if not (BACKEND / "node_modules").exists():
        print("⚠  Faltan las dependencias del backend. Corré:  cd backend && npm ci")
        return 1

    entorno = {
        **os.environ,
        "PORT": str(PUERTO),
        "AUTH_RATE_LIMIT_MAX": "100000",
        "TASK_WRITE_RATE_LIMIT_MAX": "100000",
        # El que falta en start-e2e-server.mjs. Ver el docstring y V-006.
        "GUEST_RATE_LIMIT_MAX": "100000",
    }

    ya_estaba = False
    try:
        ya_estaba = httpx.get(f"{URL}/", timeout=1.5).status_code < 500
    except Exception:
        pass

    proceso = None
    if ya_estaba:
        print(f"▸ Ya hay un backend en {URL}: se reutiliza.")
    else:
        print(f"▸ Levantando el backend Node en {URL} con MongoDB en memoria…")
        # `shell=True` en Windows intercala un cmd.exe que mantiene abiertas las
        # tuberías heredadas: el proceso padre queda esperando un EOF que nunca
        # llega, aunque los tests ya hayan terminado. Se lanza `node` directo.
        proceso = subprocess.Popen(
            [_node(), str(BACKEND / "scripts" / "start-e2e-server.mjs")],
            cwd=BACKEND,
            env=entorno,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
        )
        if not esperar_al_backend():
            print("✗ El backend no llegó a responder.")
            proceso.terminate()
            return 1
        print("  conectado.")

    objetivo = "tests/integracion/test_audio_real.py" if argumentos.solo_audio else "tests/integracion"

    print(f"\n▸ Corriendo {objetivo} contra el backend REAL\n")
    resultado = subprocess.run(
        [sys.executable, "-m", "pytest", objetivo, "-m", "integracion", "-v", "--no-header"],
        cwd=Path(__file__).resolve().parent.parent,
    )

    if proceso is not None and not argumentos.mantener:
        print("\n▸ Apagando el backend…")
        try:
            if os.name == "nt":
                proceso.send_signal(signal.CTRL_BREAK_EVENT)
            proceso.terminate()
            proceso.wait(timeout=10)
        except Exception:
            proceso.kill()

    return resultado.returncode


if __name__ == "__main__":
    raise SystemExit(principal())
