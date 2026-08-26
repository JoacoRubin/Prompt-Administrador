"""El contrato de "algo que convierte texto en voz".

Es lo que cierra el círculo y convierte una interfaz de voz en un asistente:
sin esto el sistema escucha pero no contesta, y un asistente que no contesta
obliga al usuario a mirar la pantalla, que era justamente lo que la voz venía
a evitar.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True, slots=True)
class Locucion:
    """Audio sintetizado, con lo que costó producirlo."""

    audio: bytes
    formato: str = "mp3"
    texto: str = ""
    latencia_ms: float = 0.0
    motor: str = "desconocido"

    @property
    def esta_vacia(self) -> bool:
        return not self.audio


class Locutor(Protocol):
    """Convierte texto en audio."""

    @property
    def nombre(self) -> str: ...

    async def sintetizar(self, texto: str) -> Locucion: ...
