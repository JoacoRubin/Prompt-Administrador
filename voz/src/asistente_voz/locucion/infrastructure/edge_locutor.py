"""Locutor con las voces neuronales de Microsoft Edge.

Elegido por tres razones concretas:

1. No necesita API key ni tarjeta. Cualquiera clona el repo y lo corre.
2. Tiene voces neuronales en español rioplatense de verdad, no un español
   neutro de doblaje. Para un asistente que se usa hablando, eso no es
   cosmético: una voz que suena extranjera arruina la sensación de conversación.
3. Devuelve MP3 que el navegador reproduce sin conversión.

Su límite real: no hace streaming por fragmentos, así que el usuario espera a
que termine de sintetizar toda la frase. En producción con volumen esto se
reemplaza por ElevenLabs o Azure con streaming, y por eso está detrás de un
puerto: el cambio es una línea del composition root.
"""

from __future__ import annotations

import time

from asistente_voz.locucion.domain.puertos import Locucion

# Voz argentina neuronal. `es-AR-ElenaNeural` es la alternativa femenina.
VOZ_POR_DEFECTO = "es-AR-TomasNeural"


class EdgeLocutor:
    """Adaptador sobre `edge-tts`."""

    def __init__(
        self,
        voz: str = VOZ_POR_DEFECTO,
        # El asistente habla frases cortas y funcionales. Un poco más rápido
        # que el default se siente ágil sin volverse difícil de entender.
        velocidad: str = "+8%",
    ) -> None:
        self._voz = voz
        self._velocidad = velocidad

    @property
    def nombre(self) -> str:
        return f"edge-tts:{self._voz}"

    async def sintetizar(self, texto: str) -> Locucion:
        import edge_tts

        arranque = time.perf_counter()

        comunicacion = edge_tts.Communicate(texto, self._voz, rate=self._velocidad)
        piezas = bytearray()
        async for fragmento in comunicacion.stream():
            if fragmento["type"] == "audio":
                piezas.extend(fragmento["data"])

        return Locucion(
            audio=bytes(piezas),
            formato="mp3",
            texto=texto,
            latencia_ms=(time.perf_counter() - arranque) * 1000,
            motor=self.nombre,
        )
