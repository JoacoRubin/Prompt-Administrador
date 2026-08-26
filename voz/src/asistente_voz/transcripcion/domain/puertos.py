"""El contrato de "algo que convierte audio en texto".

El puerto nombra la NECESIDAD del negocio (`Transcriptor`), no la tecnología
(`ClienteWhisper`). Ese detalle de nombre es lo que permite que mañana entre
Deepgram, o el motor del navegador, o un modelo propio, sin que el dominio se
entere de que algo cambió.

Y es la respuesta directa a la crítica que originó este proyecto: antes la IA
la ponía Chrome y no había forma de cambiarla ni de medirla. Ahora el motor es
un detalle enchufable y hay un banco de pruebas que los compara.
"""

from __future__ import annotations

from typing import Protocol

from .transcripcion import Audio, Transcripcion


class Transcriptor(Protocol):
    """Convierte audio en texto."""

    @property
    def nombre(self) -> str:
        """Identifica al motor en métricas y trazas."""
        ...

    async def transcribir(self, audio: Audio) -> Transcripcion: ...
